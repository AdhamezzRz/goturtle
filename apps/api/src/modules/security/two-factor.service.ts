import { HttpStatus, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { isStaffRole, type UserRole } from '@goturtle/shared';
import type { Db } from '../../db/client';
import { userTwoFactor, users } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuditService } from '../../core/audit.service';
import { config } from '../../config';
import { decrypt, encrypt, sha256 } from '../../common/crypto';
import { DomainError, notFound } from '../../common/errors';
import type { RequestMetaInfo } from '../../common/decorators';
import type { Principal } from '../../common/principal';
import { SettingsService } from '../settings/settings.service';
import { SecurityNotifier } from './security-notifier.service';
import { generateRecoveryCode, generateTotpSecret, normalizeRecoveryCode, otpauthUrl, verifyTotp } from './totp';

export const RECOVERY_CODE_COUNT = 10;
const CHALLENGE_TTL = '10m';

interface ChallengePayload {
  sub: string;
  typ: 'two_factor';
  /** The account has no second step yet and policy requires one: the token only allows enrolment. */
  setup: boolean;
}

type UserRow = typeof users.$inferSelect;

/**
 * Two-step login with an authenticator app (TOTP).
 *
 *  - Enrol: beginSetup() creates a pending secret (encrypted at rest with
 *    ENCRYPTION_KEY) → the user scans the QR / types the key → confirmSetup()
 *    with a valid code switches it on and returns 10 one-time recovery codes
 *    (only their SHA-256 is stored).
 *  - Sign-in: when the account has a second step, the password step returns a
 *    short-lived challenge token instead of a session; POST
 *    /auth/two-factor/verify exchanges token + code (or a recovery code) for
 *    the session. When policy requires it and the account has none, the
 *    challenge token only allows enrolment — no session without a second step.
 */
@Injectable()
export class TwoFactorService {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly jwt: JwtService,
    private readonly settings: SettingsService,
    private readonly audit: AuditService,
    private readonly notifier: SecurityNotifier,
  ) {}

  private async row(userId: string) {
    const [row] = await this.db.select().from(userTwoFactor).where(eq(userTwoFactor.userId, userId)).limit(1);
    return row ?? null;
  }

  async isEnabled(userId: string): Promise<boolean> {
    return !!(await this.row(userId))?.enabledAt;
  }

  async isRequired(role: UserRole): Promise<boolean> {
    return isStaffRole(role) && (await this.settings.get('security')).twoFactorRequiredForStaff;
  }

  async status(userId: string, role: UserRole) {
    const row = await this.row(userId);
    return {
      enabled: !!row?.enabledAt,
      enabledAt: row?.enabledAt ?? null,
      recoveryCodesLeft: row?.enabledAt ? row.recoveryCodes.length : 0,
      required: await this.isRequired(role),
    };
  }

  // ------------------------------------------------------------------ sign-in

  /** After a correct password: null = sign in directly, otherwise the challenge the client must answer. */
  async challengeFor(user: Pick<UserRow, 'id' | 'role'>) {
    const enabled = await this.isEnabled(user.id);
    const setup = !enabled && (await this.isRequired(user.role));
    if (!enabled && !setup) return null;
    const payload: ChallengePayload = { sub: user.id, typ: 'two_factor', setup };
    const challengeToken = await this.jwt.signAsync(payload, { secret: config.jwt.accessSecret, expiresIn: CHALLENGE_TTL as never });
    return { twoFactorRequired: true as const, setupRequired: setup, challengeToken, expiresInSeconds: 600 };
  }

  async readChallenge(token: string): Promise<{ userId: string; setup: boolean }> {
    try {
      const p = await this.jwt.verifyAsync<ChallengePayload>(token, { secret: config.jwt.accessSecret });
      if (p.typ !== 'two_factor' || !p.sub) throw new Error('wrong type');
      return { userId: p.sub, setup: !!p.setup };
    } catch {
      throw new DomainError('TWO_FACTOR_CHALLENGE_EXPIRED', 'This sign-in step expired. Enter your password again.', HttpStatus.UNAUTHORIZED);
    }
  }

  /**
   * Checks an authenticator code or a recovery code. Returns which one matched
   * (a recovery code is consumed), or null when the code is wrong.
   */
  async verify(userId: string, code: string): Promise<'totp' | 'recovery' | null> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(userTwoFactor).where(eq(userTwoFactor.userId, userId)).for('update');
      if (!row?.enabledAt) return null;
      const step = verifyTotp(decrypt(row.secret), code, { afterStep: row.lastStep });
      if (step !== null) {
        await tx.update(userTwoFactor).set({ lastStep: step }).where(eq(userTwoFactor.userId, userId));
        return 'totp';
      }
      const hash = sha256(normalizeRecoveryCode(code));
      if (normalizeRecoveryCode(code).length === 10 && row.recoveryCodes.includes(hash)) {
        await tx.update(userTwoFactor).set({ recoveryCodes: row.recoveryCodes.filter((h) => h !== hash) }).where(eq(userTwoFactor.userId, userId));
        return 'recovery';
      }
      return null;
    });
  }

  /** Refresh-time policy: a session that never passed the second step cannot outlive it being switched on. */
  async sessionNeedsStepUp(user: Pick<UserRow, 'id' | 'role'>, session: { twoFactor: boolean }): Promise<boolean> {
    if (session.twoFactor) return false;
    return (await this.isEnabled(user.id)) || (await this.isRequired(user.role));
  }

  // ------------------------------------------------------------------ enrolment

  /** Creates (or replaces) the pending secret. Refused once the second step is on — disable it first. */
  async beginSetup(userId: string) {
    const [user] = await this.db.select({ phone: users.phone, email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
    if (!user) throw notFound('User', userId);
    const existing = await this.row(userId);
    if (existing?.enabledAt) throw new DomainError('TWO_FACTOR_ALREADY_ENABLED', 'Two-step login is already on for this account', HttpStatus.CONFLICT);
    const secret = generateTotpSecret();
    await this.db
      .insert(userTwoFactor)
      .values({ userId, secret: encrypt(secret), recoveryCodes: [], enabledAt: null, lastStep: 0 })
      .onDuplicateKeyUpdate({ set: { secret: encrypt(secret), recoveryCodes: [], enabledAt: null, lastStep: 0, updatedAt: new Date() } });
    const company = (await this.settings.get('company')).name || 'GoTurtle';
    const account = user.email ?? user.phone;
    return { secret, otpauthUrl: otpauthUrl({ issuer: company, account, secret }), issuer: company, account, digits: 6, periodSeconds: 30 };
  }

  /** Confirms the pending secret with a code from the app and returns the recovery codes (shown once). */
  async confirmSetup(userId: string, code: string, actor: Principal | null, meta: RequestMetaInfo) {
    const plain = await this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(userTwoFactor).where(eq(userTwoFactor.userId, userId)).for('update');
      if (!row) throw new DomainError('TWO_FACTOR_NOT_STARTED', 'Start the setup first', HttpStatus.CONFLICT);
      if (row.enabledAt) throw new DomainError('TWO_FACTOR_ALREADY_ENABLED', 'Two-step login is already on for this account', HttpStatus.CONFLICT);
      const step = verifyTotp(decrypt(row.secret), code);
      if (step === null) throw invalidCode();
      const codes = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);
      await tx
        .update(userTwoFactor)
        .set({ enabledAt: new Date(), lastStep: step, recoveryCodes: codes.map((c) => sha256(normalizeRecoveryCode(c))) })
        .where(eq(userTwoFactor.userId, userId));
      return codes;
    });
    await this.audit.record(actor, { action: 'two_factor.enable', entity: 'User', entityId: userId }, meta);
    await this.notifier.toUsers([userId], {
      template: 'security_two_factor_on',
      email: true,
      en: { title: 'Two-step login is on', body: 'Your account now asks for a code from your authenticator app at every sign-in. Keep your recovery codes somewhere safe.' },
      ar: { title: 'تم تفعيل الدخول بخطوتين', body: 'حسابك دلوقتي بيطلب كود من تطبيق المصادقة مع كل تسجيل دخول. احتفظ بأكواد الاسترجاع في مكان آمن.' },
    });
    return { enabled: true, recoveryCodes: plain };
  }

  private async assertPasswordAndCode(userId: string, password: string, code: string) {
    const [user] = await this.db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      throw new DomainError('INVALID_CREDENTIALS', 'Current password is wrong', HttpStatus.BAD_REQUEST);
    }
    if (!(await this.isEnabled(userId))) throw new DomainError('TWO_FACTOR_NOT_ENABLED', 'Two-step login is not on for this account', HttpStatus.CONFLICT);
    if (!(await this.verify(userId, code))) throw invalidCode();
    return user;
  }

  async disable(userId: string, password: string, code: string, actor: Principal, meta: RequestMetaInfo) {
    const user = await this.assertPasswordAndCode(userId, password, code);
    if (await this.isRequired(user.role)) {
      throw new DomainError('TWO_FACTOR_REQUIRED', 'Two-step login is required for staff accounts and cannot be switched off', HttpStatus.FORBIDDEN);
    }
    await this.db.delete(userTwoFactor).where(eq(userTwoFactor.userId, userId));
    await this.audit.record(actor, { action: 'two_factor.disable', entity: 'User', entityId: userId }, meta);
    await this.notifier.toUsers([userId], {
      template: 'security_two_factor_off',
      email: true,
      en: { title: 'Two-step login was switched off', body: 'Your account now signs in with the password only. If you did not do this, change your password now and switch two-step login back on.' },
      ar: { title: 'تم إيقاف الدخول بخطوتين', body: 'حسابك دلوقتي بيدخل بكلمة السر بس. لو مش انت اللي عملت كده، غيّر كلمة السر حالاً وفعّل الدخول بخطوتين تاني.' },
    });
    return { enabled: false };
  }

  async regenerateRecoveryCodes(userId: string, password: string, code: string, actor: Principal, meta: RequestMetaInfo) {
    await this.assertPasswordAndCode(userId, password, code);
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);
    await this.db.update(userTwoFactor).set({ recoveryCodes: codes.map((c) => sha256(normalizeRecoveryCode(c))) }).where(eq(userTwoFactor.userId, userId));
    await this.audit.record(actor, { action: 'two_factor.recovery_codes', entity: 'User', entityId: userId }, meta);
    return { recoveryCodes: codes };
  }

  /** Admin: remove a user's second step (lost phone). The user enrols again at the next sign-in when policy requires it. */
  async adminReset(targetUserId: string, actor: Principal, meta: RequestMetaInfo) {
    const [target] = await this.db.select({ id: users.id, role: users.role, brandId: users.brandId }).from(users).where(eq(users.id, targetUserId)).limit(1);
    if (!target) throw notFound('User', targetUserId);
    // A brand owner may only reset people of the same brand.
    if (actor.kind === 'user' && actor.actorType === 'BRAND' && (!actor.brandId || target.brandId !== actor.brandId)) throw notFound('User', targetUserId);
    const row = await this.row(targetUserId);
    await this.db.delete(userTwoFactor).where(eq(userTwoFactor.userId, targetUserId));
    await this.audit.record(actor, { action: 'two_factor.admin_reset', entity: 'User', entityId: targetUserId, before: { enabled: !!row?.enabledAt } }, meta);
    if (row?.enabledAt) {
      await this.notifier.toUsers([targetUserId], {
        template: 'security_two_factor_reset',
        email: true,
        en: { title: 'Two-step login was reset', body: 'An administrator removed the authenticator from your account. Set it up again from your profile → Security.' },
        ar: { title: 'تمت إعادة ضبط الدخول بخطوتين', body: 'مسؤول النظام شال تطبيق المصادقة من حسابك. فعّله تاني من الملف الشخصي ← الأمان.' },
      });
    }
    return { ok: true, wasEnabled: !!row?.enabledAt };
  }
}

export const invalidCode = () => new DomainError('TWO_FACTOR_INVALID', 'That code is not right. Check the time on your phone and try the newest code.', HttpStatus.BAD_REQUEST);
