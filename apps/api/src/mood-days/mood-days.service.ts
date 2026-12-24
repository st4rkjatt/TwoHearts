import {
  BadRequestException,
  forwardRef,
  ForbiddenException,
  Inject,
  Injectable,
  OnModuleInit,
} from '@nestjs/common';

import type { AuthenticatedRequestUser } from '../auth/auth.types';
import { CouplesService } from '../couples/couples.service';
import { MessagesGateway } from '../messages/messages.gateway';
import type { DayMood } from './mood-day.schema';
import { MOOD_DAYS_REPOSITORY, type MoodDaysRepository } from './mood-days.repository';

export type PublicMoodDay = { day: string; mood: DayMood };

/** How far back the two can look. */
export const KEPT_DAYS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

@Injectable()
export class MoodDaysService implements OnModuleInit {
  constructor(
    private readonly couples: CouplesService,
    @Inject(MOOD_DAYS_REPOSITORY) private readonly days: MoodDaysRepository,
    @Inject(forwardRef(() => MessagesGateway))
    private readonly gateway: Pick<MessagesGateway, 'broadcastMoodDay'>,
  ) {}

  onModuleInit(): void {
    this.couples.onUnpaired((coupleId) => this.days.remove(coupleId));
  }

  async list(user: AuthenticatedRequestUser) {
    const { coupleId } = await this.pair(user);
    const all = await this.days.since(coupleId, dayOf(Date.now() - KEPT_DAYS * DAY_MS));
    const of = (mine: boolean): PublicMoodDay[] =>
      all.filter((e) => (e.userId === user.id) === mine).map(({ day, mood }) => ({ day, mood }));
    return { mine: of(true), partner: of(false) };
  }

  /** Their own mood of today; said again it changes. The day is the one on their phone's calendar. */
  async set(user: AuthenticatedRequestUser, day: string, mood: DayMood): Promise<PublicMoodDay> {
    const now = Date.now();
    // No clock on earth is more than a day away from the server's date.
    if (day < dayOf(now - DAY_MS) || day > dayOf(now + DAY_MS))
      throw new BadRequestException('Only the mood of today can be set');
    const { coupleId } = await this.pair(user);
    await this.days.set({ coupleId, userId: user.id, day, mood });
    this.gateway.broadcastMoodDay(coupleId, { userId: user.id, day, mood });
    return { day, mood };
  }

  private async pair(user: AuthenticatedRequestUser): Promise<{ coupleId: string }> {
    const couple = await this.couples.getMyCouple(user);
    if (!couple || couple.status !== 'connected' || !couple.partner)
      throw new ForbiddenException('Connect with a partner first');
    return { coupleId: couple.id };
  }
}
