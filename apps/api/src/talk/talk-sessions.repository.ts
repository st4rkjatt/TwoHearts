import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import type { TalkFeeling } from './talk-feelings';
import { TalkSession } from './talk-session.schema';

export const TALK_SESSIONS_REPOSITORY = Symbol('TALK_SESSIONS_REPOSITORY');

export interface StoredTalkSession {
  coupleId: string;
  version: number;
  /** By user id, expired ones included. */
  feelings: Record<string, TalkFeeling>;
}

export interface FeelingChange {
  coupleId: string;
  userId: string;
  clientActionId: string;
  feeling: TalkFeeling | null;
}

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
  remove(coupleId: string): Promise<void>;
}

function toStored(value: {
  coupleId: string;
  version: number;
  feelings?: Record<string, TalkFeeling>;
}): StoredTalkSession {
  return {
    coupleId: value.coupleId,
    version: value.version,
    feelings: { ...(value.feelings ?? {}) },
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
      session.version += 1;
      session.recentActions = [...session.recentActions, change.clientActionId].slice(
        -RECENT_ACTIONS,
      );
    }
    return toStored(session);
  }

  async remove(coupleId: string): Promise<void> {
    this.sessions.delete(coupleId);
  }
}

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
    // The id becomes part of a field name.
    if (!/^[A-Za-z0-9-]+$/.test(userId)) throw new Error('Unexpected user id');
    const field = `feelings.${userId}`;
    const changed = await this.model
      .findOneAndUpdate(
        { coupleId, recentActions: { $ne: clientActionId } },
        {
          ...(feeling ? { $set: { [field]: feeling } } : { $unset: { [field]: 1 } }),
          $inc: { version: 1 },
          $push: { recentActions: { $each: [clientActionId], $slice: -RECENT_ACTIONS } },
        },
        { new: true },
      )
      .lean()
      .exec();
    const session = changed ?? (await this.model.findOne({ coupleId }).lean().exec());
    return session ? toStored(session) : undefined;
  }

  async remove(coupleId: string): Promise<void> {
    await this.model.deleteOne({ coupleId }).exec();
  }

  private async upsert(coupleId: string): Promise<StoredTalkSession> {
    const value = await this.model
      .findOneAndUpdate(
        { coupleId },
        { $setOnInsert: { coupleId, version: 1 } },
        { new: true, upsert: true },
      )
      .lean()
      .exec();
    return toStored(value);
  }
}
