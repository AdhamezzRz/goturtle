import { Global, Injectable, Module, type OnModuleInit } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { JobsService } from '../../core/jobs.service';
import { BackupsModule } from '../backups/backups.module';
import { StatusModule } from '../status/status.module';
import { ErrorCaptureInterceptor } from './error-capture.interceptor';
import { ErrorEventsService } from './error-events.service';
import { LoginProtectionService } from './login-protection.service';
import { SecurityController, TwoFactorLoginController } from './security.controller';
import { SecurityNotifier } from './security-notifier.service';
import { SessionsService } from './sessions.service';
import { TwoFactorService } from './two-factor.service';

/** Failed-job scan (every minute) and hourly clean-up of sign-in history, ended sessions and old errors. */
@Injectable()
class SecurityHousekeeping implements OnModuleInit {
  constructor(
    private readonly jobs: JobsService,
    private readonly protection: LoginProtectionService,
    private readonly sessions: SessionsService,
    private readonly errors: ErrorEventsService,
  ) {}

  onModuleInit() {
    this.jobs.register({
      name: 'security.errors',
      everySeconds: 60,
      run: async () => `failed jobs recorded ${await this.errors.scanFailedJobs()}`,
    });
    this.jobs.register({
      name: 'security.housekeeping',
      everySeconds: 3600,
      run: async () => `attempts ${await this.protection.prune()}, sessions ${await this.sessions.prune()}, errors ${await this.errors.prune()}`,
    });
  }
}

/**
 * v1.2 security: two-step login (TOTP), active sessions, sign-in lockout and error alerts.
 * Global because AuthService and AuthGuard (in the global AuthModule) use these services.
 */
@Global()
@Module({
  imports: [BackupsModule, StatusModule],
  controllers: [TwoFactorLoginController, SecurityController],
  providers: [
    SecurityNotifier, LoginProtectionService, SessionsService, TwoFactorService, ErrorEventsService, SecurityHousekeeping,
    { provide: APP_INTERCEPTOR, useClass: ErrorCaptureInterceptor },
  ],
  exports: [SecurityNotifier, LoginProtectionService, SessionsService, TwoFactorService, ErrorEventsService],
})
export class SecurityModule {}
