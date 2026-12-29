import { Controller, Get, Optional } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import { readFile } from 'node:fs/promises';

import { AuthService } from '../auth/auth.service';
import { SignInPlaces } from '../auth/sign-in-places';
import { serverPulse } from '../common/server-pulse';
import { DatabaseStatusService } from '../database/database.module';
import { CrashReportsService } from '../diagnostics/crash-reports';
import { MessagesGateway } from '../messages/messages.gateway';
import { NotificationsService } from '../notifications/notifications.service';
import { AdminOnly } from './admin.guard';

const MB = 1024 * 1024;
const ANSWER_MS = 5000;

/** What the machine lets this server have; missing where there is no such limit, as on a Mac. */
async function memoryLimitMb(): Promise<number | undefined> {
  for (const file of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
    const bytes = Number(await readFile(file, 'utf8').catch(() => ''));
    // A machine without a limit says a number larger than any memory.
    if (bytes > 0 && bytes < 1024 * 1024 * MB) return Math.round(bytes / MB);
  }
  return undefined;
}

@Controller('admin/server')
@AdminOnly('metrics')
export class AdminServerController {
  constructor(
    private readonly status: DatabaseStatusService,
    private readonly gateway: MessagesGateway,
    private readonly notifications: NotificationsService,
    private readonly auth: AuthService,
    private readonly crashes: CrashReportsService,
    private readonly places: SignInPlaces,
    @Optional()
    @InjectConnection('DATABASE_CONNECTION')
    private readonly connection?: Connection,
  ) {}

  private async database() {
    const { status } = this.status.getStatus();
    const db = this.connection?.db;
    if (status !== 'connected' || !db) return { status };
    const startedAt = performance.now();
    // A clock of our own, never the driver's `timeoutMS`: with that one, a late answer goes to whoever asks
    // next (GHSA-77w5-j825-v4qm).
    let clock: NodeJS.Timeout | undefined;
    const answered = await Promise.race([
      db.command({ ping: 1 }).then(
        () => true,
        () => false,
      ),
      new Promise<boolean>((resolve) => {
        clock = setTimeout(() => resolve(false), ANSWER_MS);
      }),
    ]);
    clearTimeout(clock);
    const pingMs = Math.round(performance.now() - startedAt);
    // Not every database tells it.
    const size = answered ? await db.stats().catch(() => undefined) : undefined;
    return {
      status: answered ? status : 'error',
      ...(answered ? { pingMs } : {}),
      ...(size ? { sizeMb: Math.round(((size.dataSize + size.indexSize) / MB) * 10) / 10 } : {}),
    };
  }

  @Get()
  async server() {
    const [database, limitMb, push] = await Promise.all([
      this.database(),
      memoryLimitMb(),
      this.notifications.canRing(),
    ]);
    return {
      success: true,
      data: {
        startedAt: serverPulse.startedAt.toISOString(),
        ...(process.env.K_REVISION ? { version: process.env.K_REVISION } : {}),
        memory: {
          usedMb: Math.round(process.memoryUsage().rss / MB),
          ...(limitMb ? { limitMb } : {}),
        },
        waitMs: serverPulse.waitMs(),
        phones: this.gateway.connections,
        database,
        lastHour: serverPulse.lastHour(),
        parts: {
          push,
          letters: this.auth.sendsLetters,
          crashReports: this.crashes.isOn,
          signInPlaces: this.places.isOn,
          coupleCounts: process.env.PRODUCT_METRICS === 'on',
        },
      },
    };
  }
}
