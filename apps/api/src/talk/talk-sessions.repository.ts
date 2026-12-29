import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import type { TalkFeeling } from './talk-feelings';
import type { PickedUpFlower, TalkFlower } from './talk-flowers';
import { nextMoments, type MomentStep, type TalkAsk, type TalkMoment } from './talk-moments';
import type { TalkPosture } from './talk-postures';
import { TalkSession } from './talk-session.schema';
import type { TalkVisit, VisitRefusal, Visiting, VisitStep } from './talk-visits';

export const TALK_SESSIONS_REPOSITORY = Symbol('TALK_SESSIONS_REPOSITORY');

export interface StoredTalkSession extends Visiting {
  coupleId: string;
  version: number;
  /** By user id, expired ones included. */
  feelings: Record<string, TalkFeeling>;
  /** The rose waiting for each person, by user id. */
  flowers: Record<string, TalkFlower>;
  /** The last rose each person picked up, however long ago. */
  pickedUp: Record<string, PickedUpFlower>;
  /** Who stands or lies down, by user id; whoever sits is not listed. */
  postures: Record<string, TalkPosture>;
  /** The last moment each person played, by user id. */
  moments: Record<string, TalkMoment>;
  /** The last time someone asked for a Together moment, answered or not. */
  ask?: TalkAsk;
}

export interface MomentChange {
  coupleId: string;
  userId: string;
  /** The action's id: an action sent again counts once. */
  id: string;
  step: MomentStep;
  visitId?: string;
}

export interface PostureChange {
  coupleId: string;
  userId: string;
  clientActionId: string;
  posture: TalkPosture;
}

export interface FeelingChange {
  coupleId: string;
  userId: string;
  clientActionId: string;
  feeling: TalkFeeling | null;
}

export interface FlowerSend {
  coupleId: string;
  /** Who it is for. Its id is also the id of the action. */
  recipientId: string;
  flower: TalkFlower;
}

export interface FlowerPickUp {
  coupleId: string;
  userId: string;
  clientActionId: string;
  flowerId: string;
  /** What it is, as it was sent; it never changes for one id. */
  item?: PickedUpFlower['item'];
  at: Date;
}

/** `done` is also the answer to an action that was already counted. */
export interface ActionOutcome {
  session: StoredTalkSession;
  done: boolean;
  refused?: VisitRefusal;
}

export interface VisitChange {
  coupleId: string;
  clientActionId: string;
  /** May be asked more than once, when someone else changes the session at the same moment. */
  step: (now: Visiting) => VisitStep;
}

/** Two phones cannot keep getting in each other's way for longer. */
const VISIT_TRIES = 8;
/** Enough for every retry that can still be on its way. */
export const RECENT_ACTIONS = 20;

export interface TalkSessionsRepository {
  /** The couple's one session, created on first use. Safe when both phones ask at once. */
  ensure(coupleId: string): Promise<StoredTalkSession>;
  /**
   * Both phones may change it at the same moment, so it is one step in the database. Returns the
   * session as it is now, unchanged for an action seen before, or undefined when there is none.
   */
  setFeeling(change: FeelingChange): Promise<StoredTalkSession | undefined>;
  /** As setFeeling: one step, an action seen before changes nothing. */
  setPosture(change: PostureChange): Promise<StoredTalkSession | undefined>;
  /** As setPosture; the moment's id is its action id. */
  playMoment(change: MomentChange): Promise<ActionOutcome | undefined>;
  /** Not done while another rose is still waiting for that person. */
  sendFlower(send: FlowerSend): Promise<ActionOutcome | undefined>;
  /** Not done when that rose is no longer waiting, so it is picked up exactly once. */
  pickUpFlower(pickUp: FlowerPickUp): Promise<ActionOutcome | undefined>;
  /** One step of a visit, as one step in the database. */
  changeVisit(change: VisitChange): Promise<ActionOutcome | undefined>;
  /**
   * Someone left Talk (`at`) or came back (null). Counts the version up only when it changes
   * something: who is already marked away keeps the first moment. Undefined if nothing changed.
   */
  noteAway(
    coupleId: string,
    userId: string,
    at: Date | null,
  ): Promise<StoredTalkSession | undefined>;
  remove(coupleId: string): Promise<void>;
}

function toStored(value: {
  coupleId: string;
  version: number;
  feelings?: Record<string, TalkFeeling>;
  flowers?: Record<string, TalkFlower>;
  pickedUp?: Record<string, PickedUpFlower>;
  postures?: Record<string, TalkPosture>;
  moments?: Record<string, TalkMoment>;
  ask?: TalkAsk;
  visit?: TalkVisit;
  knockAgainAt?: Record<string, Date>;
  awaySince?: Record<string, Date>;
}): StoredTalkSession {
  return {
    coupleId: value.coupleId,
    version: value.version,
    feelings: { ...(value.feelings ?? {}) },
    flowers: { ...(value.flowers ?? {}) },
    pickedUp: { ...(value.pickedUp ?? {}) },
    postures: { ...(value.postures ?? {}) },
    moments: { ...(value.moments ?? {}) },
    ...(value.ask ? { ask: value.ask } : {}),
    ...(value.visit ? { visit: value.visit } : {}),
    knockAgainAt: { ...(value.knockAgainAt ?? {}) },
    awaySince: { ...(value.awaySince ?? {}) },
  };
}

@Injectable()
export class InMemoryTalkSessionsRepository implements TalkSessionsRepository {
  private readonly sessions = new Map<string, StoredTalkSession & { recentActions: string[] }>();

  async ensure(coupleId: string): Promise<StoredTalkSession> {
    const session = this.sessions.get(coupleId) ?? {
      coupleId,
      version: 1,
      feelings: {},
      flowers: {},
      pickedUp: {},
      postures: {},
      moments: {},
      knockAgainAt: {},
      recentActions: [],
    };
    this.sessions.set(coupleId, session);
    return toStored(session);
  }

  async setFeeling(change: FeelingChange): Promise<StoredTalkSession | undefined> {
    const session = this.sessions.get(change.coupleId);
    if (!session) return undefined;
    if (!session.recentActions.includes(change.clientActionId)) {
      if (change.feeling) session.feelings[change.userId] = change.feeling;
      else delete session.feelings[change.userId];
      this.count(session, change.clientActionId);
    }
    return toStored(session);
  }

  async setPosture(change: PostureChange): Promise<StoredTalkSession | undefined> {
    const session = this.sessions.get(change.coupleId);
    if (!session) return undefined;
    if (!session.recentActions.includes(change.clientActionId)) {
      if (change.posture === 'sit') delete session.postures[change.userId];
      else session.postures[change.userId] = change.posture;
      this.count(session, change.clientActionId);
    }
    return toStored(session);
  }

  async playMoment(change: MomentChange): Promise<ActionOutcome | undefined> {
    const session = this.sessions.get(change.coupleId);
    if (!session) return undefined;
    if (!session.recentActions.includes(change.id)) {
      const next = nextMoments(session, change);
      if ('refused' in next)
        return { session: toStored(session), done: false, refused: next.refused };
      session.moments = next.moments;
      if (next.ask) session.ask = next.ask;
      this.count(session, change.id);
    }
    return { session: toStored(session), done: true };
  }

  async sendFlower({ coupleId, recipientId, flower }: FlowerSend) {
    const session = this.sessions.get(coupleId);
    if (!session) return undefined;
    const seen = session.recentActions.includes(flower.id) || wasSent(session, recipientId, flower);
    const free = !session.flowers[recipientId];
    if (!seen && free) {
      session.flowers[recipientId] = flower;
      this.count(session, flower.id);
    }
    return { session: toStored(session), done: seen || free };
  }

  async pickUpFlower({ coupleId, userId, clientActionId, flowerId, at, item }: FlowerPickUp) {
    const session = this.sessions.get(coupleId);
    if (!session) return undefined;
    const seen = session.recentActions.includes(clientActionId);
    const waiting = session.flowers[userId]?.id === flowerId;
    if (!seen && waiting) {
      delete session.flowers[userId];
      session.pickedUp[userId] = { id: flowerId, at, ...(item ? { item } : {}) };
      this.count(session, clientActionId);
    }
    return { session: toStored(session), done: seen || waiting };
  }

  async changeVisit({ clientActionId, coupleId, step }: VisitChange) {
    const session = this.sessions.get(coupleId);
    if (!session) return undefined;
    if (session.recentActions.includes(clientActionId)) {
      return { session: toStored(session), done: true };
    }
    const result = step(toStored(session));
    if ('refused' in result) {
      return { session: toStored(session), done: false, refused: result.refused };
    }
    if ('to' in result) {
      session.visit = result.to.visit;
      session.knockAgainAt = result.to.knockAgainAt;
      this.count(session, clientActionId);
    }
    return { session: toStored(session), done: true };
  }

  async noteAway(coupleId: string, userId: string, at: Date | null) {
    const session = this.sessions.get(coupleId);
    if (!session) return undefined;
    const away = { ...(session.awaySince ?? {}) };
    if (at ? away[userId] : !away[userId]) return undefined;
    if (at) away[userId] = at;
    else delete away[userId];
    session.awaySince = away;
    session.version += 1;
    return toStored(session);
  }

  private count(session: StoredTalkSession & { recentActions: string[] }, action: string): void {
    session.version += 1;
    session.recentActions = [...session.recentActions, action].slice(-RECENT_ACTIONS);
  }

  async remove(coupleId: string): Promise<void> {
    this.sessions.delete(coupleId);
  }
}

/** A send that comes again long after it was counted. */
function wasSent(
  session: Pick<StoredTalkSession, 'flowers' | 'pickedUp'>,
  recipientId: string,
  { id }: TalkFlower,
): boolean {
  return session.flowers[recipientId]?.id === id || session.pickedUp[recipientId]?.id === id;
}

/** The id becomes part of a field name. */
function assertFieldName(userId: string): void {
  if (!/^[A-Za-z0-9-]+$/.test(userId)) throw new Error('Unexpected user id');
}

const counted = (action: string) => ({
  $inc: { version: 1 },
  $push: { recentActions: { $each: [action], $slice: -RECENT_ACTIONS } },
});

function isDuplicateKey(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

@Injectable()
export class MongoTalkSessionsRepository implements TalkSessionsRepository {
  constructor(
    @InjectModel(TalkSession.name, 'DATABASE_CONNECTION')
    private readonly model: Model<TalkSession>,
  ) {}

  async ensure(coupleId: string): Promise<StoredTalkSession> {
    try {
      return await this.upsert(coupleId);
    } catch (error) {
      // Both phones inserted at the same moment; the loser now finds the winner's session.
      if (!isDuplicateKey(error)) throw error;
      return this.upsert(coupleId);
    }
  }

  async setFeeling(change: FeelingChange): Promise<StoredTalkSession | undefined> {
    const { coupleId, userId, clientActionId, feeling } = change;
    assertFieldName(userId);
    const field = `feelings.${userId}`;
    const changed = await this.model
      .findOneAndUpdate(
        { coupleId, recentActions: { $ne: clientActionId } },
        {
          ...(feeling ? { $set: { [field]: feeling } } : { $unset: { [field]: 1 } }),
          ...counted(clientActionId),
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    const session = changed ?? (await this.model.findOne({ coupleId }).lean().exec());
    return session ? toStored(session) : undefined;
  }

  async setPosture(change: PostureChange): Promise<StoredTalkSession | undefined> {
    const { coupleId, userId, clientActionId, posture } = change;
    assertFieldName(userId);
    const field = `postures.${userId}`;
    const changed = await this.model
      .findOneAndUpdate(
        { coupleId, recentActions: { $ne: clientActionId } },
        {
          ...(posture === 'sit' ? { $unset: { [field]: 1 } } : { $set: { [field]: posture } }),
          ...counted(clientActionId),
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    const session = changed ?? (await this.model.findOne({ coupleId }).lean().exec());
    return session ? toStored(session) : undefined;
  }

  async playMoment(change: MomentChange): Promise<ActionOutcome | undefined> {
    const { coupleId, userId, id } = change;
    assertFieldName(userId);
    for (let i = 0; i < VISIT_TRIES; i += 1) {
      const now = await this.model.findOne({ coupleId }).lean().exec();
      if (!now) return undefined;
      const session = toStored(now);
      if (now.recentActions?.includes(id)) return { session, done: true };
      const next = nextMoments(session, change);
      if ('refused' in next) return { session, done: false, refused: next.refused };
      const changed = await this.model
        .findOneAndUpdate(
          { coupleId, version: now.version },
          { $set: next, ...counted(id) },
          { returnDocument: 'after' },
        )
        .lean()
        .exec();
      if (changed) return { session: toStored(changed), done: true };
    }
    throw new Error('The session keeps changing');
  }

  async sendFlower({ coupleId, recipientId, flower }: FlowerSend) {
    assertFieldName(recipientId);
    const waiting = `flowers.${recipientId}`;
    const changed = await this.model
      .findOneAndUpdate(
        {
          coupleId,
          recentActions: { $ne: flower.id },
          [waiting]: { $exists: false },
          [`pickedUp.${recipientId}.id`]: { $ne: flower.id },
        },
        { $set: { [waiting]: flower }, ...counted(flower.id) },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    if (changed) return { session: toStored(changed), done: true };
    const now = await this.model.findOne({ coupleId }).lean().exec();
    if (!now) return undefined;
    const session = toStored(now);
    const seen = now.recentActions?.includes(flower.id) ?? false;
    return { session, done: seen || wasSent(session, recipientId, flower) };
  }

  async pickUpFlower({ coupleId, userId, clientActionId, flowerId, at, item }: FlowerPickUp) {
    assertFieldName(userId);
    const waiting = `flowers.${userId}`;
    const changed = await this.model
      .findOneAndUpdate(
        { coupleId, recentActions: { $ne: clientActionId }, [`${waiting}.id`]: flowerId },
        {
          $unset: { [waiting]: 1 },
          $set: { [`pickedUp.${userId}`]: { id: flowerId, at, ...(item ? { item } : {}) } },
          ...counted(clientActionId),
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    if (changed) return { session: toStored(changed), done: true };
    const now = await this.model.findOne({ coupleId }).lean().exec();
    if (!now) return undefined;
    return { session: toStored(now), done: now.recentActions?.includes(clientActionId) ?? false };
  }

  async changeVisit({ clientActionId, coupleId, step }: VisitChange) {
    for (let i = 0; i < VISIT_TRIES; i += 1) {
      const now = await this.model.findOne({ coupleId }).lean().exec();
      if (!now) return undefined;
      const session = toStored(now);
      if (now.recentActions?.includes(clientActionId)) return { session, done: true };
      const result = step(session);
      if ('refused' in result) return { session, done: false, refused: result.refused };
      if ('done' in result) return { session, done: true };
      // Every change counts the version up, so this only succeeds on what was just looked at.
      const changed = await this.model
        .findOneAndUpdate(
          { coupleId, version: now.version },
          { $set: result.to, ...counted(clientActionId) },
          { returnDocument: 'after' },
        )
        .lean()
        .exec();
      if (changed) return { session: toStored(changed), done: true };
    }
    throw new Error('The session keeps changing');
  }

  async noteAway(coupleId: string, userId: string, at: Date | null) {
    assertFieldName(userId);
    const field = `awaySince.${userId}`;
    const changed = await this.model
      .findOneAndUpdate(
        // Only a real change: the first moment away stays, and a return needs someone away.
        { coupleId, [field]: { $exists: !at } },
        at
          ? { $set: { [field]: at }, $inc: { version: 1 } }
          : { $unset: { [field]: 1 }, $inc: { version: 1 } },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    return changed ? toStored(changed) : undefined;
  }

  async remove(coupleId: string): Promise<void> {
    await this.model.deleteOne({ coupleId }).exec();
  }

  private async upsert(coupleId: string): Promise<StoredTalkSession> {
    const value = await this.model
      .findOneAndUpdate(
        { coupleId },
        { $setOnInsert: { coupleId, version: 1 } },
        { returnDocument: 'after', upsert: true },
      )
      .lean()
      .exec();
    return toStored(value);
  }
}
