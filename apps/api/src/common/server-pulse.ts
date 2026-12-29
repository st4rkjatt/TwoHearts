import type { NextFunction, Request, Response } from 'express';
import { monitorEventLoopDelay } from 'node:perf_hooks';

const MINUTE_MS = 60_000;
const KEPT_MINUTES = 60;
/** One column of the picture. */
const COLUMN_MINUTES = 5;

type Minute = {
  minute: number;
  requests: number;
  /** Answered with 500 or more: our fault. */
  errors: number;
  /** Answered with 429: too many from one place. */
  refused: number;
  ms: number;
  slowest: number;
};

/** How this server did in the last hour. Only in its memory, and only numbers: no address, no person. */
export class ServerPulse {
  private minutes: Minute[] = [];
  private readonly loop = monitorEventLoopDelay({ resolution: 20 });
  readonly startedAt = new Date();

  constructor() {
    this.loop.enable();
  }

  add(status: number, ms: number, now = Date.now()): void {
    const minute = Math.floor(now / MINUTE_MS);
    let current = this.minutes.at(-1);
    if (current?.minute !== minute) {
      current = { minute, requests: 0, errors: 0, refused: 0, ms: 0, slowest: 0 };
      this.minutes.push(current);
      this.minutes = this.minutes.filter((one) => one.minute > minute - KEPT_MINUTES);
    }
    current.requests++;
    if (status >= 500) current.errors++;
    if (status === 429) current.refused++;
    current.ms += ms;
    current.slowest = Math.max(current.slowest, ms);
  }

  /** Before every other step, so that refused requests are counted too. */
  readonly watch = (_request: Request, response: Response, next: NextFunction): void => {
    const startedAt = performance.now();
    response.once('finish', () => this.add(response.statusCode, performance.now() - startedAt));
    next();
  };

  lastHour(now = Date.now()) {
    const current = Math.floor(now / MINUTE_MS);
    const counted = this.minutes.filter(({ minute }) => minute > current - KEPT_MINUTES);
    const sum = (key: 'requests' | 'errors' | 'refused' | 'ms', of = counted) =>
      of.reduce((all, one) => all + one[key], 0);
    const requests = sum('requests');
    return {
      requests,
      errors: sum('errors'),
      refused: sum('refused'),
      ...(requests > 0
        ? {
            averageMs: Math.round(sum('ms') / requests),
            slowestMs: Math.round(Math.max(...counted.map(({ slowest }) => slowest))),
          }
        : {}),
      columns: Array.from({ length: KEPT_MINUTES / COLUMN_MINUTES }, (_, index) => {
        const from = current - KEPT_MINUTES + 1 + index * COLUMN_MINUTES;
        const of = counted.filter(({ minute }) => minute >= from && minute < from + COLUMN_MINUTES);
        return {
          at: new Date(from * MINUTE_MS).toISOString(),
          requests: sum('requests', of),
          errors: sum('errors', of),
        };
      }),
    };
  }

  /** How long work waits for its turn since this was asked the last time; much of it means too much to do. */
  waitMs(): number {
    const ms = this.loop.percentile(99) / 1e6;
    this.loop.reset();
    return Number.isFinite(ms) ? Math.max(0, Math.round(ms - 20)) : 0;
  }
}

/** One for the whole server: it is counted before the app and its parts exist. */
export const serverPulse = new ServerPulse();
