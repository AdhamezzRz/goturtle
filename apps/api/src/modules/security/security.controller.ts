import { Body, Controller, ForbiddenException, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { eq } from 'drizzle-orm';
import { Access, CurrentPrincipal, Public, RequestMeta, type RequestMetaInfo } from '../../common/decorators';
import type { Principal } from '../../common/principal';
import { notFound } from '../../common/errors';
import type { Db } from '../../db/client';
import { users } from '../../db/schema';
import { InjectDb } from '../../core/database.module';
import { AuthService } from '../auth/auth.service';
import { LoginProtectionService } from './login-protection.service';
import { SessionsService } from './sessions.service';
import { invalidCode, TwoFactorService } from './two-factor.service';
import { AdminSessionsQueryDto, ChallengeCodeDto, ChallengeDto, CodeDto, CurrentSessionId, ErrorEventsQueryDto, ErrorStatusDto, PasswordCodeDto } from './security.dto';
import { ErrorEventsService } from './error-events.service';

const STRICT = { default: { limit: 10, ttl: 60_000 } };
const SELF = { actors: ['staff', 'brand', 'courier'] as Array<'staff' | 'brand' | 'courier'> };

function me(p: Principal) {
  if (p.kind !== 'user') throw new ForbiddenException('A user account is required');
  return p;
}

/** Second step of the sign-in (public: authenticated by the challenge token from POST /auth/login). */
@ApiTags('Auth')
@Controller({ path: 'auth/two-factor', version: '1' })
export class TwoFactorLoginController {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly auth: AuthService,
    private readonly twoFactor: TwoFactorService,
    private readonly protection: LoginProtectionService,
  ) {}

  private async account(userId: string) {
    const [u] = await this.db.select({ id: users.id, phone: users.phone }).from(users).where(eq(users.id, userId)).limit(1);
    if (!u) throw notFound('User', userId);
    return this.protection.account(u, u.phone);
  }

  @Public()
  @Throttle(STRICT)
  @Post('verify')
  @HttpCode(200)
  @ApiOperation({ summary: 'Exchange the challenge token + authenticator (or recovery) code for a session' })
  async verify(@Body() dto: ChallengeCodeDto, @RequestMeta() meta: RequestMetaInfo) {
    const challenge = await this.twoFactor.readChallenge(dto.challengeToken);
    const account = await this.account(challenge.userId);
    await this.protection.assertAllowed(account, meta);
    const method = await this.twoFactor.verify(challenge.userId, dto.code);
    if (!method) {
      await this.protection.recordFailure(account, meta, 'BAD_CODE');
      throw invalidCode();
    }
    const session = await this.auth.completeLogin(challenge.userId, meta, { twoFactor: true });
    const status = await this.twoFactor.status(challenge.userId, session.user.role);
    return { ...session, usedRecoveryCode: method === 'recovery', recoveryCodesLeft: status.recoveryCodesLeft };
  }

  @Public()
  @Throttle(STRICT)
  @Post('setup')
  @HttpCode(200)
  @ApiOperation({ summary: 'Required enrolment during sign-in: get the secret / QR for the authenticator app' })
  async setup(@Body() dto: ChallengeDto) {
    const challenge = await this.twoFactor.readChallenge(dto.challengeToken);
    return this.twoFactor.beginSetup(challenge.userId);
  }

  @Public()
  @Throttle(STRICT)
  @Post('setup/confirm')
  @HttpCode(200)
  @ApiOperation({ summary: 'Required enrolment during sign-in: confirm with a code, receive the session and the recovery codes' })
  async confirm(@Body() dto: ChallengeCodeDto, @RequestMeta() meta: RequestMetaInfo) {
    const challenge = await this.twoFactor.readChallenge(dto.challengeToken);
    const { recoveryCodes } = await this.twoFactor.confirmSetup(challenge.userId, dto.code, null, meta);
    const session = await this.auth.completeLogin(challenge.userId, meta, { twoFactor: true });
    return { ...session, recoveryCodes };
  }
}

@ApiTags('Security')
@ApiBearerAuth()
@Controller({ path: 'security', version: '1' })
export class SecurityController {
  constructor(
    @InjectDb() private readonly db: Db,
    private readonly twoFactor: TwoFactorService,
    private readonly sessions: SessionsService,
    private readonly protection: LoginProtectionService,
    private readonly errors: ErrorEventsService,
  ) {}

  // ---------------------------------------------------------------- two-step (self)

  @Access(SELF)
  @Get('two-factor')
  @ApiOperation({ summary: 'Two-step login status of the signed-in user' })
  status(@CurrentPrincipal() p: Principal) {
    const u = me(p);
    return this.twoFactor.status(u.userId, u.role);
  }

  @Access(SELF)
  @Throttle(STRICT)
  @Post('two-factor/setup')
  @HttpCode(200)
  @ApiOperation({ summary: 'Start enrolment: returns the secret and the otpauth:// URL for the QR code' })
  setup(@CurrentPrincipal() p: Principal) {
    return this.twoFactor.beginSetup(me(p).userId);
  }

  @Access(SELF)
  @Throttle(STRICT)
  @Post('two-factor/enable')
  @HttpCode(200)
  @ApiOperation({ summary: 'Confirm enrolment with a code — returns 10 one-time recovery codes (shown once)' })
  async enable(@CurrentPrincipal() p: Principal, @Body() dto: CodeDto, @CurrentSessionId() sid: string | null, @RequestMeta() meta: RequestMetaInfo) {
    const u = me(p);
    const out = await this.twoFactor.confirmSetup(u.userId, dto.code, p, meta);
    // This device proved the code; every other device has to sign in again with it.
    if (sid) await this.sessions.markTwoFactor(sid);
    const signedOut = await this.sessions.endAllForUser(u.userId, 'TWO_FACTOR_ON', sid);
    return { ...out, otherSessionsSignedOut: signedOut };
  }

  @Access(SELF)
  @Throttle(STRICT)
  @Post('two-factor/disable')
  @HttpCode(200)
  @ApiOperation({ summary: 'Switch two-step login off (needs the password and a code)' })
  disable(@CurrentPrincipal() p: Principal, @Body() dto: PasswordCodeDto, @RequestMeta() meta: RequestMetaInfo) {
    return this.twoFactor.disable(me(p).userId, dto.password, dto.code, p, meta);
  }

  @Access(SELF)
  @Throttle(STRICT)
  @Post('two-factor/recovery-codes')
  @HttpCode(200)
  @ApiOperation({ summary: 'Replace the recovery codes (needs the password and a code)' })
  recoveryCodes(@CurrentPrincipal() p: Principal, @Body() dto: PasswordCodeDto, @RequestMeta() meta: RequestMetaInfo) {
    return this.twoFactor.regenerateRecoveryCodes(me(p).userId, dto.password, dto.code, p, meta);
  }

  // ---------------------------------------------------------------- sessions (self)

  @Access(SELF)
  @Get('sessions')
  @ApiOperation({ summary: "Where you're signed in" })
  mySessions(@CurrentPrincipal() p: Principal, @CurrentSessionId() sid: string | null) {
    return this.sessions.listMine(me(p).userId, sid);
  }

  @Access(SELF)
  @Post('sessions/revoke-others')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign out every device except this one' })
  revokeOthers(@CurrentPrincipal() p: Principal, @CurrentSessionId() sid: string | null, @RequestMeta() meta: RequestMetaInfo) {
    return this.sessions.revokeOthers(me(p).userId, sid, p, meta);
  }

  @Access(SELF)
  @Post('sessions/:id/revoke')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign out one of your devices' })
  revokeMine(@Param('id') id: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.sessions.revokeMine(me(p).userId, id, p, meta);
  }

  // ---------------------------------------------------------------- admin

  @Access({ actors: ['staff'], permissions: ['users.manage'] })
  @Get('admin/sessions')
  @ApiOperation({ summary: 'Admin: open sessions of every user (filter by user, search name / phone / IP)' })
  adminSessions(@Query() q: AdminSessionsQueryDto) {
    return this.sessions.adminList(q);
  }

  @Access({ actors: ['staff'], permissions: ['users.manage'] })
  @Post('admin/sessions/:id/revoke')
  @HttpCode(200)
  adminRevoke(@Param('id') id: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.sessions.adminRevoke(id, p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['users.manage'] })
  @Get('users/:userId')
  @ApiOperation({ summary: 'Admin: security overview of one user (two-step status, lock, open sessions)' })
  async userOverview(@Param('userId') userId: string) {
    const [u] = await this.db.select({ id: users.id, name: users.name, role: users.role, phone: users.phone }).from(users).where(eq(users.id, userId)).limit(1);
    if (!u) throw notFound('User', userId);
    const [twoFactor, lock, sessions] = await Promise.all([
      this.twoFactor.status(u.id, u.role),
      this.protection.lockFor(u.id),
      this.sessions.listMine(u.id, null),
    ]);
    return { user: u, twoFactor, lock, sessions: sessions.sessions };
  }

  @Access({ actors: ['staff'], permissions: ['users.manage'] })
  @Post('users/:userId/sessions/revoke-all')
  @HttpCode(200)
  @ApiOperation({ summary: 'Admin: sign a user out everywhere' })
  adminRevokeAll(@Param('userId') userId: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.sessions.adminRevokeAll(userId, p, meta);
  }

  @Access({ actors: ['staff', 'brand'], permissions: ['users.manage'] })
  @Post('users/:userId/two-factor/reset')
  @HttpCode(200)
  @ApiOperation({ summary: "Admin (or the brand owner for their own team): remove a user's second step, e.g. after a lost phone" })
  adminResetTwoFactor(@Param('userId') userId: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.twoFactor.adminReset(userId, p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['users.manage'] })
  @Get('lockouts')
  @ApiOperation({ summary: 'Admin: locked accounts / IP addresses and the latest failed sign-ins' })
  lockouts() {
    return this.protection.overview();
  }

  @Access({ actors: ['staff'], permissions: ['users.manage'] })
  @Post('lockouts/:id/unlock')
  @HttpCode(200)
  unlock(@Param('id') id: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.protection.unlock(id, p, meta);
  }

  // ---------------------------------------------------------------- error alerts

  @Access({ actors: ['staff'], permissions: ['settings.manage'] })
  @Get('errors')
  @ApiOperation({ summary: 'Server errors and failed jobs, one row per fingerprint (newest first), with counts per status' })
  errorList(@Query() q: ErrorEventsQueryDto) {
    return this.errors.list(q);
  }

  @Access({ actors: ['staff'], permissions: ['settings.manage'] })
  @Get('errors/:id')
  @ApiOperation({ summary: 'One error with its stack trace and (secret-free) request context' })
  errorDetail(@Param('id') id: string) {
    return this.errors.get(id);
  }

  @Access({ actors: ['staff'], permissions: ['settings.manage'] })
  @Post('errors/:id/status')
  @HttpCode(200)
  @ApiOperation({ summary: 'Mark an error resolved or ignored (with a note), or open it again' })
  errorStatus(@Param('id') id: string, @Body() dto: ErrorStatusDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.errors.setStatus(id, dto.status, dto.note, p, meta);
  }
}
