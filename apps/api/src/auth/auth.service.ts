import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { SignupDto } from '../users/users.dto';
import { StoredUser, USERS_REPOSITORY, UsersRepository } from '../users/users.repository';
import { PublicUser, UsersService } from '../users/users.service';
import { AuthTokenPayload, TokenKind } from './auth.types';
import { FirebaseGoogleIdentity } from './firebase-google-identity';
import { AuthRateLimiter } from './auth-rate-limiter';
import { hashPassword, verifyPassword } from './passwords';
import { RECOVERY_NOTIFIER, RecoveryNotifier, RESET_MINUTES } from './recovery-notifier';
import { LoginDto, ResetPasswordDto } from '../users/users.dto';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

export interface AuthResult extends AuthTokens {
  user: PublicUser;
}

export const ACCESS_TOKEN_SECONDS = 900;
const REFRESH_TOKEN_SECONDS = 60 * 60 * 24 * 30;
const RESET_TOKEN_MS = RESET_MINUTES * 60 * 1000;
/** Told when every session of a person ends at once: a new password was set. */
export type SessionsEndedListener = (userId: string) => unknown;

/** Until they say what their partner calls them. The partner sees it, so it is nothing out of the email. */
const NEW_NAME = 'Feelmii member';

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class AuthService {
  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    @Inject(USERS_REPOSITORY) private readonly repository: UsersRepository,
    @Inject(RECOVERY_NOTIFIER) private readonly recoveryNotifier: RecoveryNotifier,
    private readonly rateLimiter: AuthRateLimiter,
    private readonly googleIdentity: FirebaseGoogleIdentity = new FirebaseGoogleIdentity(),
  ) {}

  private readonly sessionsEnded: SessionsEndedListener[] = [];

  onSessionsEnded(listener: SessionsEndedListener): void {
    this.sessionsEnded.push(listener);
  }

  async signup(input: SignupDto): Promise<AuthResult> {
    this.rateLimiter.check(`signup:${input.email}`, 3, 15 * 60 * 1000);
    const user = await this.usersService.create({
      email: input.email,
      passwordHash: await hashPassword(input.password),
      displayName: input.displayName ?? NEW_NAME,
      city: input.city ?? '',
      ...(input.avatarLook ? { avatarLook: input.avatarLook } : {}),
      ...(input.acceptedTerms
        ? { termsVersion: input.acceptedTerms, termsAcceptedAt: new Date() }
        : {}),
    });
    return this.issueTokens(user);
  }

  async login(input: LoginDto): Promise<AuthResult> {
    this.rateLimiter.check(`login:${input.email}`, 5, 15 * 60 * 1000);
    const user = await this.usersService.findByEmail(input.email);
    if (!(await verifyPassword(input.password, user?.passwordHash)) || !user) {
      throw new UnauthorizedException('Invalid email or password');
    }
    return this.issueTokens(user);
  }

  async googleLogin(idToken: string, password?: string): Promise<AuthResult> {
    const identity = await this.googleIdentity.verify(idToken);
    const googleProfile = { profilePhotoUrl: identity.photoUrl };
    const existingIdentity = await this.repository.findByFirebaseUid(identity.uid);
    if (existingIdentity) return this.issueTokens(existingIdentity, googleProfile);

    const email = this.usersService.normalizeEmail(identity.email);
    const existingAccount = await this.usersService.findByEmail(email);
    if (existingAccount) {
      if (existingAccount.firebaseUid === identity.uid)
        return this.issueTokens(existingAccount, googleProfile);
      if (existingAccount.firebaseUid || !existingAccount.passwordHash) {
        throw new UnauthorizedException('This Google account could not be connected.');
      }
      if (!password) throw new ConflictException('Enter your Feelmii password to connect Google.');
      this.rateLimiter.check(`login:${email}`, 5, 15 * 60 * 1000);
      if (!(await verifyPassword(password, existingAccount.passwordHash))) {
        throw new UnauthorizedException('Incorrect Feelmii password.');
      }
      const linked = await this.repository.linkFirebaseUid(
        existingAccount.id,
        identity.uid,
        existingAccount.passwordHash,
      );
      if (!linked) throw new UnauthorizedException('This Google account could not be connected.');
      return this.issueTokens(linked, googleProfile);
    }

    let user: StoredUser;
    try {
      user = await this.usersService.create({
        email,
        firebaseUid: identity.uid,
        displayName: identity.name?.trim().slice(0, 80) || NEW_NAME,
        city: '',
      });
    } catch (error) {
      if (!(error instanceof ConflictException)) throw error;
      const concurrent = await this.repository.findByFirebaseUid(identity.uid);
      if (concurrent) return this.issueTokens(concurrent, googleProfile);
      throw new ConflictException('Enter your Feelmii password to connect Google.');
    }
    return this.issueTokens(user, googleProfile);
  }

  async refresh(refreshToken: string): Promise<AuthTokens> {
    let payload: AuthTokenPayload;
    try {
      payload = await this.jwtService.verifyAsync<AuthTokenPayload>(refreshToken);
    } catch {
      throw new UnauthorizedException('Invalid or expired refresh token');
    }
    if (payload.kind !== 'refresh') throw new UnauthorizedException('Invalid refresh token');

    const user = await this.repository.findById(payload.sub);
    if (
      !user?.refreshTokenHash ||
      user.refreshTokenHash !== hashToken(refreshToken) ||
      !user.refreshTokenExpiresAt ||
      user.refreshTokenExpiresAt.getTime() <= Date.now()
    ) {
      throw new UnauthorizedException('Refresh token has been revoked');
    }
    return this.issueTokens(user);
  }

  /** The same answer, as fast, whether or not the address has an account. */
  async requestPasswordReset(email: string, ip?: string): Promise<{ message: string }> {
    if (!this.recoveryNotifier.ready) {
      throw new ServiceUnavailableException('Password emails are not available right now.');
    }
    this.rateLimiter.check(`recovery:${email}`, 3, 15 * 60 * 1000);
    if (ip) this.rateLimiter.check(`recovery-ip:${ip}`, 20, 60 * 60 * 1000);
    void this.sendRecovery(email).catch(() => undefined);
    return { message: 'If an account exists, recovery instructions will be sent.' };
  }

  private async sendRecovery(email: string): Promise<void> {
    const user = await this.usersService.findByEmail(email);
    if (!user || user.switchedOffAt) return;
    const token = randomBytes(32).toString('hex');
    // The newest link replaces an earlier one.
    await this.repository.updateById(user.id, {
      passwordResetTokenHash: hashToken(token),
      passwordResetExpiresAt: new Date(Date.now() + RESET_TOKEN_MS),
    });
    await this.recoveryNotifier.deliver(user.email, token);
  }

  /** The link works once, also when it is opened on two phones at the same moment. */
  async resetPassword(input: ResetPasswordDto, ip?: string): Promise<{ message: string }> {
    if (ip) this.rateLimiter.check(`reset-ip:${ip}`, 30, 60 * 60 * 1000);
    const user = await this.repository.useResetToken(
      hashToken(input.token),
      await hashPassword(input.newPassword),
      new Date(),
    );
    if (!user) throw new UnauthorizedException('Invalid or expired recovery token');
    // Whoever is signed in anywhere has to know the new password. A pass from before runs out by
    // itself within ACCESS_TOKEN_SECONDS.
    await Promise.allSettled(this.sessionsEnded.map(async (tell) => tell(user.id)));
    return { message: 'Password reset successfully.' };
  }

  private async issueTokens(
    user: StoredUser,
    googleProfile?: { profilePhotoUrl?: string },
  ): Promise<AuthResult> {
    if (user.switchedOffAt) {
      throw new ForbiddenException(
        'This account is switched off because its deletion was asked for.',
      );
    }
    const [accessToken, refreshToken] = await Promise.all([
      this.sign(user, 'access', ACCESS_TOKEN_SECONDS),
      this.sign(user, 'refresh', REFRESH_TOKEN_SECONDS),
    ]);
    await this.repository.updateById(user.id, {
      ...googleProfile,
      refreshTokenHash: hashToken(refreshToken),
      refreshTokenExpiresAt: new Date(Date.now() + REFRESH_TOKEN_SECONDS * 1000),
    });
    const refreshed = (await this.repository.findById(user.id)) ?? user;
    return {
      accessToken,
      refreshToken,
      expiresIn: ACCESS_TOKEN_SECONDS,
      user: this.usersService.toPublicUser(refreshed),
    };
  }

  private sign(user: StoredUser, kind: TokenKind, expiresIn: number): Promise<string> {
    return this.jwtService.signAsync(
      { sub: user.id, email: user.email, kind, jti: randomUUID() },
      { expiresIn },
    );
  }
}
