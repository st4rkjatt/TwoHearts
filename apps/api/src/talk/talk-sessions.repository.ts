import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { TalkSession } from './talk-session.schema';

export const TALK_SESSIONS_REPOSITORY = Symbol('TALK_SESSIONS_REPOSITORY');

export interface StoredTalkSession {
  coupleId: string;
  version: number;
}

export interface TalkSessionsRepository {
  /** The couple's one session, created on first use. Safe when both phones ask at once. */
  ensure(coupleId: string): Promise<StoredTalkSession>;
  remove(coupleId: string): Promise<void>;
}

@Injectable()
export class InMemoryTalkSessionsRepository implements TalkSessionsRepository {
  private readonly sessions = new Map<string, StoredTalkSession>();

  async ensure(coupleId: string): Promise<StoredTalkSession> {
    const session = this.sessions.get(coupleId) ?? { coupleId, version: 1 };
    this.sessions.set(coupleId, session);
    return { ...session };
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
    return { coupleId: value.coupleId, version: value.version };
  }
}
