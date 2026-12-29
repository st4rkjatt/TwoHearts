import { Controller, Get, Global, Inject, Injectable, Module } from '@nestjs/common';
import { InjectModel, MongooseModule, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { AdminOnly } from '../admin/admin.guard';
import {
  ACTIVE_HOURS,
  ActiveHour,
  ActiveHours,
  ActiveHoursController,
  ActiveHourSchema,
  InMemoryActiveHours,
  MongoActiveHours,
} from './active-hours';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const KEPT_SECONDS = 90 * 24 * 60 * 60;
/** Nothing after this can change a pair's three answers. */
const WATCHED_MS = 8 * DAY_MS;
const PAIRS = Symbol('PAIRS');

/**
 * Three answers about a new pair and nothing else: when they were invited and connected, whether each
 * did something for the other, and whether both were there on day 7. Never what they did or said.
 */
@Schema({ collection: 'pair_milestones' })
export class PairMilestones {
  /** The invite and the couple it becomes are one record, so this is both. */
  @Prop({ required: true, unique: true }) coupleId!: string;
  @Prop({ required: true, index: true }) inviterId!: string;
  @Prop({ type: Date, required: true, expires: KEPT_SECONDS }) invitedAt!: Date;
  @Prop({ type: Date }) connectedAt?: Date;
  /** Only until the other one answers; then nobody's id is needed. */
  @Prop({ type: String }) firstGestureBy?: string;
  @Prop({ type: Date }) exchangedAt?: Date;
  @Prop({ type: String }) day7By?: string;
  @Prop({ type: Boolean }) bothOnDay7?: boolean;
}
export const PairMilestonesSchema = SchemaFactory.createForClass(PairMilestones);

export type StoredPair = Omit<PairMilestones, never>;

export interface PairStore {
  invited(coupleId: string, inviterId: string, now: Date): Promise<void>;
  connected(coupleId: string, inviterId: string, now: Date): Promise<void>;
  find(coupleId: string): Promise<StoredPair | undefined>;
  gesture(coupleId: string, userId: string, now: Date): Promise<void>;
  day7(coupleId: string, userId: string): Promise<void>;
  all(): Promise<StoredPair[]>;
}

@Injectable()
export class InMemoryPairStore implements PairStore {
  private readonly pairs = new Map<string, StoredPair>();
  async invited(coupleId: string, inviterId: string, invitedAt: Date) {
    if (!this.pairs.has(coupleId)) this.pairs.set(coupleId, { coupleId, inviterId, invitedAt });
  }
  async connected(coupleId: string, inviterId: string, now: Date) {
    await this.invited(coupleId, inviterId, now);
    this.pairs.get(coupleId)!.connectedAt ??= now;
  }
  async find(coupleId: string) {
    return this.pairs.get(coupleId);
  }
  async gesture(coupleId: string, userId: string, now: Date) {
    const pair = this.pairs.get(coupleId);
    if (!pair || pair.exchangedAt) return;
    if (!pair.firstGestureBy) pair.firstGestureBy = userId;
    else if (pair.firstGestureBy !== userId) {
      pair.exchangedAt = now;
      delete pair.firstGestureBy;
    }
  }
  async day7(coupleId: string, userId: string) {
    const pair = this.pairs.get(coupleId);
    if (!pair || pair.bothOnDay7) return;
    if (!pair.day7By) pair.day7By = userId;
    else if (pair.day7By !== userId) {
      pair.bothOnDay7 = true;
      delete pair.day7By;
    }
  }
  async all() {
    return [...this.pairs.values()];
  }
}

@Injectable()
export class MongoPairStore implements PairStore {
  constructor(
    @InjectModel(PairMilestones.name, 'DATABASE_CONNECTION')
    private readonly model: Model<PairMilestones>,
  ) {}
  async invited(coupleId: string, inviterId: string, invitedAt: Date) {
    await this.model
      .updateOne({ coupleId }, { $setOnInsert: { inviterId, invitedAt } }, { upsert: true })
      .exec();
  }
  async connected(coupleId: string, inviterId: string, now: Date) {
    await this.invited(coupleId, inviterId, now);
    await this.model
      .updateOne({ coupleId, connectedAt: { $exists: false } }, { $set: { connectedAt: now } })
      .exec();
  }
  async find(coupleId: string) {
    return (await this.model.findOne({ coupleId }).lean().exec()) ?? undefined;
  }
  async gesture(coupleId: string, userId: string, now: Date) {
    const open = { coupleId, exchangedAt: { $exists: false } };
    const first = await this.model
      .updateOne(
        { ...open, firstGestureBy: { $exists: false } },
        { $set: { firstGestureBy: userId } },
      )
      .exec();
    if (first.modifiedCount > 0) return;
    await this.model
      .updateOne(
        { ...open, firstGestureBy: { $exists: true, $ne: userId } },
        { $set: { exchangedAt: now }, $unset: { firstGestureBy: 1 } },
      )
      .exec();
  }
  async day7(coupleId: string, userId: string) {
    const open = { coupleId, bothOnDay7: { $exists: false } };
    const first = await this.model
      .updateOne({ ...open, day7By: { $exists: false } }, { $set: { day7By: userId } })
      .exec();
    if (first.modifiedCount > 0) return;
    await this.model
      .updateOne(
        { ...open, day7By: { $exists: true, $ne: userId } },
        { $set: { bothOnDay7: true }, $unset: { day7By: 1 } },
      )
      .exec();
  }
  async all() {
    return this.model.find().lean().exec();
  }
}

export type PairAnswers = {
  /** Everybody's first invite, once its 24 hours are over. */
  invites: { counted: number; connectedWithin24h: number };
  exchanges: { counted: number; within24h: number };
  day7: { counted: number; bothActive: number };
};

export function answers(pairs: StoredPair[], now: number): PairAnswers {
  const first = new Map<string, StoredPair>();
  for (const pair of pairs) {
    const known = first.get(pair.inviterId);
    if (!known || pair.invitedAt < known.invitedAt) first.set(pair.inviterId, pair);
  }
  const within = (from: Date, to: Date | undefined) =>
    to !== undefined && to.getTime() - from.getTime() <= DAY_MS;
  const invites = [...first.values()].filter((pair) => now - pair.invitedAt.getTime() >= DAY_MS);
  const connected = pairs.flatMap((pair) =>
    pair.connectedAt ? [{ ...pair, connectedAt: pair.connectedAt }] : [],
  );
  const dayOld = connected.filter((pair) => now - pair.connectedAt.getTime() >= DAY_MS);
  const eightDays = connected.filter((pair) => now - pair.connectedAt.getTime() >= WATCHED_MS);
  return {
    invites: {
      counted: invites.length,
      connectedWithin24h: invites.filter((pair) => within(pair.invitedAt, pair.connectedAt)).length,
    },
    exchanges: {
      counted: dayOld.length,
      within24h: dayOld.filter((pair) => within(pair.connectedAt, pair.exchangedAt)).length,
    },
    day7: {
      counted: eightDays.length,
      bothActive: eightDays.filter((pair) => pair.bothOnDay7).length,
    },
  };
}

/**
 * Off unless PRODUCT_METRICS is "on": the privacy policy has to say so first. A failure here never
 * touches what the couple does, and nobody waits for it.
 */
@Injectable()
export class PairMetrics {
  constructor(@Inject(PAIRS) private readonly pairs: PairStore) {}
  /** Pairs whose answers cannot change any more, so that a chat does not ask at each message. */
  private readonly settled = new Set<string>();

  private run(work: () => Promise<void>): void {
    if (this.isOn) void work().catch(() => undefined);
  }

  get isOn(): boolean {
    return process.env.PRODUCT_METRICS === 'on';
  }

  invited(coupleId: string, inviterId: string, now = new Date()): void {
    this.run(() => this.pairs.invited(coupleId, inviterId, now));
  }

  connected(coupleId: string, inviterId: string, now = new Date()): void {
    this.run(() => this.pairs.connected(coupleId, inviterId, now));
  }

  /** Something done for the other on purpose: a message, note, reaction, drawing, gift or feeling. */
  gesture(coupleId: string, userId: string, now = new Date()): void {
    if (this.settled.has(`gesture:${coupleId}`)) return;
    this.run(async () => {
      const pair = await this.pairs.find(coupleId);
      if (
        !pair?.connectedAt ||
        pair.exchangedAt ||
        now.getTime() - pair.connectedAt.getTime() > DAY_MS
      ) {
        this.settle(`gesture:${coupleId}`);
        return;
      }
      await this.pairs.gesture(coupleId, userId, now);
    });
  }

  /** The app was opened by this person. */
  opened(coupleId: string, userId: string, now = new Date()): void {
    if (this.settled.has(`open:${coupleId}`)) return;
    this.run(async () => {
      const pair = await this.pairs.find(coupleId);
      const age = pair?.connectedAt ? now.getTime() - pair.connectedAt.getTime() : Infinity;
      if (age >= WATCHED_MS) this.settle(`open:${coupleId}`);
      else if (age >= 7 * DAY_MS) await this.pairs.day7(coupleId, userId);
    });
  }

  private settle(key: string): void {
    if (this.settled.size > 20_000) this.settled.clear();
    this.settled.add(key);
  }

  async report(now = Date.now()): Promise<PairAnswers> {
    return answers(await this.pairs.all(), now);
  }
}

@Controller('admin/metrics')
@AdminOnly('metrics')
export class PairMetricsController {
  constructor(private readonly metrics: PairMetrics) {}
  @Get()
  async report() {
    return { success: true, data: { on: this.metrics.isOn, ...(await this.metrics.report()) } };
  }
}

const withMongo = Boolean(process.env.MONGO_URI);

@Global()
@Module({
  imports: withMongo
    ? [
        MongooseModule.forFeature(
          [
            { name: PairMilestones.name, schema: PairMilestonesSchema },
            { name: ActiveHour.name, schema: ActiveHourSchema },
          ],
          'DATABASE_CONNECTION',
        ),
      ]
    : [],
  controllers: [PairMetricsController, ActiveHoursController],
  providers: [
    { provide: PAIRS, useClass: withMongo ? MongoPairStore : InMemoryPairStore },
    PairMetrics,
    { provide: ACTIVE_HOURS, useClass: withMongo ? MongoActiveHours : InMemoryActiveHours },
    ActiveHours,
  ],
  exports: [PairMetrics, ActiveHours],
})
export class MetricsModule {}
