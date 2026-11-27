import { HttpException, HttpStatus, Injectable } from '@nestjs/common';

@Injectable()
export class MessageRateLimiter {
  private readonly activity = new Map<string, number[]>();
  constructor(
    private readonly max = 30,
    private readonly windowMs = 60_000,
  ) {}

  assertAllowed(userId: string, now = Date.now()): void {
    const recent = (this.activity.get(userId) ?? []).filter((at) => now - at < this.windowMs);
    if (recent.length >= this.max)
      throw new HttpException('Message rate limit reached', HttpStatus.TOO_MANY_REQUESTS);
    recent.push(now);
    this.activity.set(userId, recent);
  }
}
