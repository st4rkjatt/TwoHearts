import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';

import { SignupDto } from '../users/users.dto';
import { StoredUser, USERS_REPOSITORY, UsersRepository } from '../users/users.repository';
import { PublicUser, UsersService } from '../users/users.service';
import { AuthTokenPayload, TokenKind } from './auth.types';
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

const ACCESS_TOKEN_SECONDS = 900;
const REFRESH_TOKEN_SECONDS = 60 * 60 * 24 * 30;
const RESET_TOKEN_SECONDS = 60 * 30;

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derivedKey = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derivedKey}`;
}

function verifyPassword(password: string, encoded: string): boolean {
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
  ) {}

  async signup(input: SignupDto): Promise<AuthResult> {
    this.rateLimiter.check(`signup:${input.email}`, 3, 15 * 60 * 1000);
    const user = await this.usersService.create({
      email: input.email,
      passwordHash: hashPassword(input.password),
      displayName: input.displayName,
      city: input.city,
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

  private async issueTokens(user: StoredUser): Promise<AuthResult> {
    const [accessToken, refreshToken] = await Promise.all([
      this.sign(user, 'access', ACCESS_TOKEN_SECONDS),
      this.sign(user, 'refresh', REFRESH_TOKEN_SECONDS),
    ]);
    await this.repository.updateById(user.id, {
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
