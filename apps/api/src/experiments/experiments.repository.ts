import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { randomUUID } from 'node:crypto';

import { DailyAnswer, DoorHug, DoorHugState } from './experiments.schemas';

export const EXPERIMENTS_REPOSITORY = Symbol('EXPERIMENTS_REPOSITORY');

export type StoredHug = {
  id: string;
  coupleId: string;
  fromUserId: string;
  state: DoorHugState;
  clientActionId: string;
  leftAt: Date;
  expiresAt: Date;
};
export type StoredAnswer = {
  coupleId: string;
  userId: string;
  day: string;
  answer: string;
  answeredAt: Date;
};
export type HugAnswer = Exclude<DoorHugState, 'waiting'>;

export interface ExperimentsRepository {
  /** The one that waits already, or this one. */
  leaveHug(hug: Omit<StoredHug, 'id' | 'state'>, now: Date): Promise<StoredHug>;
  waitingHugs(coupleId: string, now: Date): Promise<StoredHug[]>;
  /** Undefined when it was settled before, on another phone or by the other person. */
  settleHug(
    id: string,
    coupleId: string,
    by: { from: string } | { notFrom: string },
    state: HugAnswer,
    now: Date,
  ): Promise<StoredHug | undefined>;
  acceptedHugs(coupleId: string, since: Date): Promise<number>;
  /** The first answer stands: the other one may have read it. */
  answer(input: StoredAnswer): Promise<void>;
  answers(coupleId: string, fromDay: string, toDay: string): Promise<StoredAnswer[]>;
  forget(coupleId: string): Promise<void>;
}

@Injectable()
export class InMemoryExperimentsRepository implements ExperimentsRepository {
  private hugs: StoredHug[] = [];
  private said: StoredAnswer[] = [];

  async leaveHug(hug: Omit<StoredHug, 'id' | 'state'>, now: Date) {
    const known = this.hugs.find(
      (one) =>
        one.coupleId === hug.coupleId &&
        one.fromUserId === hug.fromUserId &&
        (one.clientActionId === hug.clientActionId ||
          (one.state === 'waiting' && one.expiresAt > now)),
    );
    if (known) return known;
    const left: StoredHug = { ...hug, id: randomUUID(), state: 'waiting' };
    this.hugs.push(left);
    return left;
  }
  async waitingHugs(coupleId: string, now: Date) {
    return this.hugs.filter(
      (hug) => hug.coupleId === coupleId && hug.state === 'waiting' && hug.expiresAt > now,
    );
  }
  async settleHug(
    id: string,
    coupleId: string,
    by: { from: string } | { notFrom: string },
    state: HugAnswer,
    now: Date,
  ) {
    const hug = this.hugs.find(
      (one) =>
        one.id === id &&
        one.coupleId === coupleId &&
        one.state === 'waiting' &&
        one.expiresAt > now &&
        ('from' in by ? one.fromUserId === by.from : one.fromUserId !== by.notFrom),
    );
    if (hug) hug.state = state;
    return hug;
  }
  async acceptedHugs(coupleId: string, since: Date) {
    return this.hugs.filter(
      (hug) => hug.coupleId === coupleId && hug.state === 'accepted' && hug.leftAt >= since,
    ).length;
  }
  async answer(input: StoredAnswer) {
    const known = this.said.some(
      ({ coupleId, day, userId }) =>
        coupleId === input.coupleId && day === input.day && userId === input.userId,
    );
    if (!known) this.said.push(input);
  }
  async answers(coupleId: string, fromDay: string, toDay: string) {
    return this.said.filter(
      (one) => one.coupleId === coupleId && one.day >= fromDay && one.day <= toDay,
    );
  }
  async forget(coupleId: string) {
    this.hugs = this.hugs.filter((hug) => hug.coupleId !== coupleId);
    this.said = this.said.filter((one) => one.coupleId !== coupleId);
  }
}

const DAY_MS = 24 * 60 * 60 * 1000;
const isDuplicate = (error: unknown) => (error as { code?: number } | null)?.code === 11000;
const toHug = (raw: DoorHug & { _id: unknown }): StoredHug => ({
  id: String(raw._id),
  coupleId: raw.coupleId,
  fromUserId: raw.fromUserId,
  state: raw.state,
  clientActionId: raw.clientActionId,
  leftAt: raw.leftAt,
  expiresAt: raw.expiresAt,
});

@Injectable()
export class MongoExperimentsRepository implements ExperimentsRepository {
  constructor(
    @InjectModel(DoorHug.name, 'DATABASE_CONNECTION') private readonly hugs: Model<DoorHug>,
    @InjectModel(DailyAnswer.name, 'DATABASE_CONNECTION')
    private readonly said: Model<DailyAnswer>,
  ) {}

  async leaveHug(hug: Omit<StoredHug, 'id' | 'state'>, now: Date) {
    const { coupleId, fromUserId, clientActionId } = hug;
    // One that ran out still says "waiting"; it must not stand in the way of a new one.
    await this.hugs
      .updateMany(
        { coupleId, fromUserId, state: 'waiting', expiresAt: { $lte: now } },
        { $set: { state: 'cancelled' } },
      )
      .exec();
    try {
      const made = await this.hugs.create({
        ...hug,
        state: 'waiting',
        forgetAt: new Date(hug.leftAt.getTime() + 8 * DAY_MS),
      });
      return toHug(made.toObject());
    } catch (error) {
      if (!isDuplicate(error)) throw error;
      const known = await this.hugs
        .findOne({ coupleId, fromUserId, $or: [{ clientActionId }, { state: 'waiting' }] })
        .lean()
        .exec();
      if (!known) throw error;
      return toHug(known);
    }
  }
  async waitingHugs(coupleId: string, now: Date) {
    const found = await this.hugs
      .find({ coupleId, state: 'waiting', expiresAt: { $gt: now } })
      .lean()
      .exec();
    return found.map(toHug);
  }
  async settleHug(
    id: string,
    coupleId: string,
    by: { from: string } | { notFrom: string },
    state: HugAnswer,
    now: Date,
  ) {
    if (!isValidObjectId(id)) return undefined;
    const settled = await this.hugs
      .findOneAndUpdate(
        {
          _id: id,
          coupleId,
          state: 'waiting',
          expiresAt: { $gt: now },
          fromUserId: 'from' in by ? by.from : { $ne: by.notFrom },
        },
        { $set: { state } },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    return settled ? toHug(settled) : undefined;
  }
  async acceptedHugs(coupleId: string, since: Date) {
    return this.hugs
      .countDocuments({ coupleId, state: 'accepted', leftAt: { $gte: since } })
      .exec();
  }
  async answer({ coupleId, day, userId, answer, answeredAt }: StoredAnswer) {
    await this.said
      .updateOne(
        { coupleId, day, userId },
        { $setOnInsert: { answer, answeredAt } },
        { upsert: true },
      )
      .exec()
      .catch((error: unknown) => {
        if (!isDuplicate(error)) throw error;
      });
  }
  async answers(coupleId: string, fromDay: string, toDay: string) {
    return this.said
      .find({ coupleId, day: { $gte: fromDay, $lte: toDay } }, { _id: 0, __v: 0 })
      .lean()
      .exec();
  }
  async forget(coupleId: string) {
    await Promise.all([
      this.hugs.deleteMany({ coupleId }).exec(),
      this.said.deleteMany({ coupleId }).exec(),
    ]);
  }
}
