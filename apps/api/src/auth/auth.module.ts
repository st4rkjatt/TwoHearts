import { forwardRef, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { Mailer } from '../common/mailer';
import { UsersModule } from '../users/users.module';
import { JwtAccessGuard } from './auth.guard';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { FirebaseGoogleIdentity } from './firebase-google-identity';
import { AuthRateLimiter } from './auth-rate-limiter';
import { MailRecoveryNotifier, RECOVERY_NOTIFIER } from './recovery-notifier';
import {
  InMemoryPlaceStore,
  MongoPlaceStore,
  SIGN_IN_PLACES,
  SignInPlace,
  SignInPlaces,
  SignInPlaceSchema,
} from './sign-in-places';

const withMongo = Boolean(process.env.MONGO_URI);

@Module({
  imports: [
    ...(withMongo
      ? [
          MongooseModule.forFeature(
            [{ name: SignInPlace.name, schema: SignInPlaceSchema }],
            'DATABASE_CONNECTION',
          ),
        ]
      : []),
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
    { provide: SIGN_IN_PLACES, useClass: withMongo ? MongoPlaceStore : InMemoryPlaceStore },
    SignInPlaces,
    JwtAccessGuard,
  ],
  exports: [AuthService, FirebaseGoogleIdentity, JwtAccessGuard, JwtModule, SignInPlaces],
})
export class AuthModule {}
