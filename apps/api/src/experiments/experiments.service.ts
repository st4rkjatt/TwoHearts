import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';

import { AuthenticatedRequestUser } from '../auth/auth.types';
import { CouplesService } from '../couples/couples.service';
import { DrawingsService } from '../drawings/drawings.service';
import { MessagesGateway } from '../messages/messages.gateway';
import { MoodDaysService } from '../mood-days/mood-days.service';
import { QuestionLanguage, questionOf } from './daily-questions';
import { EXPERIMENTS_REPOSITORY, ExperimentsRepository } from './experiments.repository';

export const EXPERIMENTS = ['door-hug', 'daily-question', 'our-week'] as const;
export type Experiment = (typeof EXPERIMENTS)[number];

const DAY_MS = 24 * 60 * 60 * 1000;
export const HUG_WAITS_MS = DAY_MS;
/** A late answer still counts for a day or two; nobody loses anything by skipping one. */
const ANSWER_BACK_DAYS = 2;

/** EXPERIMENTS names the ones that are on, with commas. Without it there are none. */
export function experimentsOn(): Experiment[] {
  const named = (process.env.EXPERIMENTS ?? '').split(',').map((name) => name.trim());
  return EXPERIMENTS.filter((name) => named.includes(name));
}

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const daysBefore = (day: string, days: number) =>
  dayOf(Date.parse(`${day}T00:00:00Z`) - days * DAY_MS);

@Injectable()
export class ExperimentsService implements OnModuleInit {
  constructor(
    private readonly couples: CouplesService,
    @Inject(EXPERIMENTS_REPOSITORY) private readonly repository: ExperimentsRepository,
    private readonly gateway: Pick<MessagesGateway, 'tellMember'>,
    private readonly drawings: Pick<DrawingsService, 'list'>,
    private readonly moodDays: Pick<MoodDaysService, 'list'>,
  ) {}

  onModuleInit(): void {
    this.couples.onUnpaired((coupleId) => this.repository.forget(coupleId));
  }

  private async pair(user: AuthenticatedRequestUser, experiment: Experiment) {
    // As if it did not exist: an app that asks anyway learns nothing.
    if (!experimentsOn().includes(experiment)) throw new NotFoundException();
    const couple = await this.couples.getMyCouple(user);
    if (couple?.status !== 'connected' || !couple.partner?.id) {
      throw new ForbiddenException('Connect with a partner first');
    }
    return { coupleId: couple.id, partnerId: couple.partner.id };
  }

  async hugs(user: AuthenticatedRequestUser) {
    const { coupleId } = await this.pair(user, 'door-hug');
    const waiting = await this.repository.waitingHugs(coupleId, new Date());
    const of = (mine: boolean) => {
      const hug = waiting.find(({ fromUserId }) => (fromUserId === user.id) === mine);
      return hug
        ? { id: hug.id, leftAt: hug.leftAt.toISOString(), expiresAt: hug.expiresAt.toISOString() }
        : null;
    };
    return { mine: of(true), forMe: of(false) };
  }

  async leaveHug(user: AuthenticatedRequestUser, clientActionId: string) {
    const { coupleId, partnerId } = await this.pair(user, 'door-hug');
    const now = new Date();
    await this.repository.leaveHug(
      {
        coupleId,
        fromUserId: user.id,
        clientActionId,
        leftAt: now,
        expiresAt: new Date(now.getTime() + HUG_WAITS_MS),
      },
      now,
    );
    this.gateway.tellMember(partnerId, 'hug:door', { coupleId });
    return this.hugs(user);
  }

  async takeHugBack(user: AuthenticatedRequestUser, id: string) {
    const { coupleId, partnerId } = await this.pair(user, 'door-hug');
    await this.repository.settleHug(id, coupleId, { from: user.id }, 'cancelled', new Date());
    this.gateway.tellMember(partnerId, 'hug:door', { coupleId });
    return this.hugs(user);
  }

  /** `play` on one phone only: a second one, or a late tap, finds it settled. No feeling changes. */
  async answerHug(user: AuthenticatedRequestUser, id: string, accept: boolean) {
    const { coupleId, partnerId } = await this.pair(user, 'door-hug');
    const state = accept ? 'accepted' : 'declined';
    const settled = await this.repository.settleHug(
      id,
      coupleId,
      { notFrom: user.id },
      state,
      new Date(),
    );
    if (settled) {
      // A "no" is not reported as one: their hug is simply not waiting any more.
      this.gateway.tellMember(partnerId, 'hug:door', {
        coupleId,
        ...(accept ? { accepted: id } : {}),
      });
    }
    return { play: accept && settled !== undefined };
  }

  private checkDay(day: string): void {
    const now = Date.now();
    if (day < dayOf(now - (ANSWER_BACK_DAYS + 1) * DAY_MS) || day > dayOf(now + DAY_MS)) {
      throw new BadRequestException('This day is over');
    }
  }

  async question(user: AuthenticatedRequestUser, day: string, language: QuestionLanguage) {
    const { coupleId } = await this.pair(user, 'daily-question');
    this.checkDay(day);
    const answers = await this.repository.answers(coupleId, day, day);
    const mine = answers.find(({ userId }) => userId === user.id);
    const theirs = answers.find(({ userId }) => userId !== user.id);
    return {
      day,
      question: questionOf(day, language),
      ...(mine ? { mine: mine.answer } : {}),
      // Here and not in the app: without one's own answer, the other's words never leave the server.
      partner: { answered: Boolean(theirs), ...(mine && theirs ? { answer: theirs.answer } : {}) },
    };
  }

  async answerQuestion(
    user: AuthenticatedRequestUser,
    day: string,
    answer: string,
    language: QuestionLanguage,
  ) {
    const { coupleId, partnerId } = await this.pair(user, 'daily-question');
    this.checkDay(day);
    const before = await this.repository.answers(coupleId, day, day);
    if (before.some((one) => one.userId === user.id && one.answer !== answer)) {
      throw new ConflictException('You answered this one already');
    }
    await this.repository.answer({
      coupleId,
      userId: user.id,
      day,
      answer,
      answeredAt: new Date(),
    });
    this.gateway.tellMember(partnerId, 'question:answered', { coupleId, day });
    return this.question(user, day, language);
  }

  /** The seven days up to `day`: only what both can see in the app anyway, and no words from the chat. */
  async week(user: AuthenticatedRequestUser, day: string, language: QuestionLanguage) {
    const { coupleId } = await this.pair(user, 'our-week');
    this.checkDay(day);
    const from = daysBefore(day, 6);
    const since = new Date(`${from}T00:00:00Z`);
    const [drawings, moods, answers, hugs] = await Promise.all([
      this.drawings.list(user, 50),
      this.moodDays.list(user),
      this.repository.answers(coupleId, from, day),
      this.repository.acceptedHugs(coupleId, since),
    ]);
    const inWeek = (one: { day: string }) => one.day >= from && one.day <= day;
    const both = [...new Set(answers.map((one) => one.day))].flatMap((one) => {
      const mine = answers.find((a) => a.day === one && a.userId === user.id);
      const theirs = answers.find((a) => a.day === one && a.userId !== user.id);
      return mine && theirs
        ? [
            {
              day: one,
              question: questionOf(one, language).text,
              mine: mine.answer,
              partner: theirs.answer,
            },
          ]
        : [];
    });
    const week = {
      from,
      to: day,
      drawings: drawings
        .filter((drawing) => drawing.createdAt >= since)
        .slice(0, 6)
        .map((drawing) => ({
          id: drawing.id,
          createdAt: drawing.createdAt.toISOString(),
          mine: drawing.senderUserId === user.id,
        })),
      moods: { mine: moods.mine.filter(inWeek), partner: moods.partner.filter(inWeek) },
      answers: both,
      hugs,
    };
    const empty =
      week.drawings.length +
      week.moods.mine.length +
      week.moods.partner.length +
      both.length +
      hugs;
    return { ...week, empty: empty === 0 };
  }
}
