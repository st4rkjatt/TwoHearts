import { forwardRef, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';

import { Mailer } from '../common/mailer';
import { UsersModule } from '../users/users.module';
import { JwtAccessGuard } from './auth.guard';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { FirebaseGoogleIdentity } from './firebase-google-identity';
import { AuthRateLimiter } from './auth-rate-limiter';
import { MailRecoveryNotifier, RECOVERY_NOTIFIER } from './recovery-notifier';

@Module({
  imports: [
    forwardRef(() => UsersModule),
    JwtModule.register({
      secret: process.env.AUTH_JWT_SECRET ?? 'twohearts-development-only-secret',
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    FirebaseGoogleIdentity,
    AuthRateLimiter,
    Mailer,
    { provide: RECOVERY_NOTIFIER, useClass: MailRecoveryNotifier },
    JwtAccessGuard,
  ],
  exports: [AuthService, FirebaseGoogleIdentity, JwtAccessGuard, JwtModule],
})
export class AuthModule {}
