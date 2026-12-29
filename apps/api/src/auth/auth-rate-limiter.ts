import { HttpException, HttpStatus, Injectable } from '@nestjs/common';

interface AttemptState {
  count: number;
  expiresAt: number;
}

const PRUNE_THRESHOLD = 1024;
const PRUNE_EVERY_MS = 10_000;

@Injectable()
export class AuthRateLimiter {
  private readonly attempts = new Map<string, AttemptState>();
  private nextPruneAt = 0;

  private prune(now: number): void {
    // Not at every call: with many callers at once, going through all of them is the expensive part.
    if (this.attempts.size < PRUNE_THRESHOLD || now < this.nextPruneAt) return;
    this.nextPruneAt = now + PRUNE_EVERY_MS;
    for (const [key, state] of this.attempts) {
      if (state.expiresAt <= now) this.attempts.delete(key);
    }
  }

  check(key: string, maximum: number, windowMs: number): void {
    const now = Date.now();
    this.prune(now);
    const current = this.attempts.get(key);
    if (!current || current.expiresAt <= now) {
      this.attempts.set(key, { count: 1, expiresAt: now + windowMs });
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

  remaining(key: string, maximum: number): number {
    const now = Date.now();
    const current = this.attempts.get(key);
    if (!current || current.expiresAt <= now) return maximum;
    return Math.max(0, maximum - current.count);
  }
}
