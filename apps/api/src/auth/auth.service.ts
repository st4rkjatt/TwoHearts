import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';

import { SignupDto } from '../users/users.dto';
import { StoredUser, USERS_REPOSITORY, UsersRepository } from '../users/users.repository';
import { PublicUser, UsersService } from '../users/users.service';
import { AuthTokenPayload, TokenKind } from './auth.types';
import { FirebaseGoogleIdentity } from './firebase-google-identity';
import { AuthRateLimiter } from './auth-rate-limiter';
import { NoopRecoveryNotifier, RecoveryNotifier } from './recovery-notifier';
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
const RESET_TOKEN_SECONDS = 60 * 30;

function accountName(email: string): string {
  return email.split('@', 1)[0]?.trim().slice(0, 80) || 'TwoHearts member';
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derivedKey = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derivedKey}`;
}

function verifyPassword(password: string, encoded?: string): boolean {
  if (!encoded) return false;
  const [salt, expected] = encoded.split(':');
  if (!salt || !expected) return false;
  const actual = scryptSync(password, salt, 64);
  const expectedBuffer = Buffer.from(expected, 'hex');
  return expectedBuffer.length === actual.length && timingSafeEqual(actual, expectedBuffer);
}

@Injectable()
export class AuthService {
  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    @Inject(USERS_REPOSITORY) private readonly repository: UsersRepository,
    @Inject(NoopRecoveryNotifier) private readonly recoveryNotifier: RecoveryNotifier,
    private readonly rateLimiter: AuthRateLimiter,
    private readonly googleIdentity: FirebaseGoogleIdentity = new FirebaseGoogleIdentity(),
  ) {}

  async signup(input: SignupDto): Promise<AuthResult> {
    this.rateLimiter.check(`signup:${input.email}`, 3, 15 * 60 * 1000);
    const user = await this.usersService.create({
      email: input.email,
      passwordHash: hashPassword(input.password),
      displayName: input.displayName ?? accountName(input.email),
      city: input.city ?? '',
      ...(input.avatarLook ? { avatarLook: input.avatarLook } : {}),
    });
    return this.issueTokens(user);
  }

  async login(input: LoginDto): Promise<AuthResult> {
    this.rateLimiter.check(`login:${input.email}`, 5, 15 * 60 * 1000);
    const user = await this.usersService.findByEmail(input.email);
    if (!user || !verifyPassword(input.password, user.passwordHash)) {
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
      if (!password)
        throw new ConflictException('Enter your TwoHearts password to connect Google.');
      this.rateLimiter.check(`login:${email}`, 5, 15 * 60 * 1000);
      if (!verifyPassword(password, existingAccount.passwordHash)) {
        throw new UnauthorizedException('Incorrect TwoHearts password.');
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
        displayName: identity.name?.trim().slice(0, 80) || accountName(email),
        city: '',
      });
    } catch (error) {
      if (!(error instanceof ConflictException)) throw error;
      const concurrent = await this.repository.findByFirebaseUid(identity.uid);
      if (concurrent) return this.issueTokens(concurrent, googleProfile);
      throw new ConflictException('Enter your TwoHearts password to connect Google.');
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

  async requestPasswordReset(email: string): Promise<{ message: string }> {
    this.rateLimiter.check(`recovery:${email}`, 3, 15 * 60 * 1000);
    const user = await this.usersService.findByEmail(email);
    if (user) {
      const token = randomBytes(32).toString('hex');
      await this.repository.updateById(user.id, {
        passwordResetTokenHash: hashToken(token),
        passwordResetExpiresAt: new Date(Date.now() + RESET_TOKEN_SECONDS * 1000),
      });
      await this.recoveryNotifier.deliver(user.email, token);
    }
    return { message: 'If an account exists, recovery instructions will be sent.' };
  }

  async resetPassword(input: ResetPasswordDto): Promise<{ message: string }> {
    const users = await this.findUserByResetToken(input.token);
    if (!users) throw new UnauthorizedException('Invalid or expired recovery token');
    await this.repository.updateById(users.id, {
      passwordHash: hashPassword(input.newPassword),
      passwordResetTokenHash: undefined,
      passwordResetExpiresAt: undefined,
      refreshTokenHash: undefined,
      refreshTokenExpiresAt: undefined,
    });
    return { message: 'Password reset successfully.' };
  }

  private async findUserByResetToken(token: string): Promise<StoredUser | undefined> {
    const candidate = await this.repository.findByResetTokenHash(hashToken(token));
    if (
      !candidate?.passwordResetExpiresAt ||
      candidate.passwordResetExpiresAt.getTime() <= Date.now()
    ) {
      return undefined;
    }
    return candidate;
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
