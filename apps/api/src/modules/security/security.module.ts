import { Global, Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { JobsService } from '../../core/jobs.service';
import { BackupsModule } from '../backups/backups.module';
import { LoginProtectionService } from './login-protection.service';
import { SecurityController, TwoFactorLoginController } from './security.controller';
import { SecurityNotifier } from './security-notifier.service';
import { SessionsService } from './sessions.service';
import { TwoFactorService } from './two-factor.service';

/** Hourly clean-up of sign-in history and ended sessions. */
@Injectable()
class SecurityHousekeeping implements OnModuleInit {
  constructor(
    private readonly jobs: JobsService,
    private readonly protection: LoginProtectionService,
    private readonly sessions: SessionsService,
  ) {}

  onModuleInit() {
    this.jobs.register({
      name: 'security.housekeeping',
      everySeconds: 3600,
      run: async () => `attempts ${await this.protection.prune()}, sessions ${await this.sessions.prune()}`,
    });
  }
}

/**
 * v1.2 security: two-step login (TOTP), active sessions and sign-in lockout.
 * Global because AuthService and AuthGuard (in the global AuthModule) use these services.
 */
@Global()
@Module({
  imports: [BackupsModule],
  controllers: [TwoFactorLoginController, SecurityController],
  providers: [SecurityNotifier, LoginProtectionService, SessionsService, TwoFactorService, SecurityHousekeeping],
  exports: [SecurityNotifier, LoginProtectionService, SessionsService, TwoFactorService],
})
export class SecurityModule {}
