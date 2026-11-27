import { HttpException, HttpStatus, Injectable } from '@nestjs/common';

interface AttemptState {
  count: number;
  firstAttemptAt: number;
}

@Injectable()
export class AuthRateLimiter {
  private readonly attempts = new Map<string, AttemptState>();

  check(key: string, maximum: number, windowMs: number): void {
    const now = Date.now();
    const current = this.attempts.get(key);
    if (!current || now - current.firstAttemptAt >= windowMs) {
      this.attempts.set(key, { count: 1, firstAttemptAt: now });
      return;
    }
    if (current.count >= maximum) {
      throw new HttpException(
        'Too many attempts. Please try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    current.count += 1;
  }
}
