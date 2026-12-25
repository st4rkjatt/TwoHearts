import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';

import { AuthRateLimiter } from '../auth/auth-rate-limiter';

export const ADMIN_SECRET_MIN = 24;
const WRONG_TRIES = 10;
const WRONG_TRIES_WINDOW_MS = 15 * 60 * 1000;

const digest = (text: string) => createHash('sha256').update(text).digest();

/**
 * Only for the owner's own admin app. Without an ADMIN_SECRET of at least 24 characters these
 * addresses do not exist at all.
 */
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly limiter: AuthRateLimiter) {}

  canActivate(context: ExecutionContext): boolean {
    const secret = process.env.ADMIN_SECRET ?? '';
    if (secret.length < ADMIN_SECRET_MIN) throw new NotFoundException();

    const request = context.switchToHttp().getRequest<Request>();
    const wrongTries = `admin:${request.ip}`;
    if (this.limiter.remaining(wrongTries, WRONG_TRIES) === 0) {
      throw new HttpException(
        'Too many attempts. Please try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const given = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1] ?? '';
    if (timingSafeEqual(digest(given), digest(secret))) return true;
    this.limiter.check(wrongTries, WRONG_TRIES, WRONG_TRIES_WINDOW_MS);
    throw new UnauthorizedException('Wrong admin password');
  }
}
