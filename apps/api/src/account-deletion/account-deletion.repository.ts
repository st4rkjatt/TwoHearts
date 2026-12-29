import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type FilterQuery, Model } from 'mongoose';

import {
  containing,
  cursorId,
  has,
  PAGE,
  type Page,
  pageInMemory,
  type PageQuery,
  toPage,
} from '../common/paging';
import { AccountDeletionRequest, type DeletionStatus } from './account-deletion.schema';

export const ACCOUNT_DELETION_REPOSITORY = Symbol('ACCOUNT_DELETION_REPOSITORY');

/** The text is a part of the email or the reason, or a whole id. */
export interface DeletionSearch extends PageQuery {
  statuses: readonly DeletionStatus[];
  newestFirst?: boolean;
}

export interface AccountDeletionRepository {
  find(userId: string): Promise<AccountDeletionRequest | null>;
  /** Keeps the first one: asking again must not move the promised dates. */
  addOnce(request: AccountDeletionRequest): Promise<AccountDeletionRequest>;
  search(query: DeletionSearch): Promise<Page<AccountDeletionRequest>>;
  /** How many have this status, and the one of them that asked first. */
  waiting(status: DeletionStatus): Promise<{ count: number; first?: AccountDeletionRequest }>;
  markDeactivated(userId: string, at: Date): Promise<void>;
  /** Only that it was asked and done is left: no email, no words. */
  markDeleted(userId: string, at: Date): Promise<void>;
}

@Injectable()
export class InMemoryAccountDeletionRepository implements AccountDeletionRepository {
  private readonly requests = new Map<string, AccountDeletionRequest>();

  async find(userId: string): Promise<AccountDeletionRequest | null> {
    return this.requests.get(userId) ?? null;
  }

  async addOnce(request: AccountDeletionRequest): Promise<AccountDeletionRequest> {
    const known = this.requests.get(request.userId);
    if (known) return known;
    this.requests.set(request.userId, { ...request });
    return request;
  }

  async search({ text, statuses, newestFirst, ...page }: DeletionSearch) {
    const found = [...this.requests.values()].filter(
      ({ userId, email, reason, status }) =>
        statuses.includes(status) && (userId === text || has(text, email, reason)),
    );
    return pageInMemory(newestFirst ? found.reverse() : found, page, ({ userId }) => userId);
  }

  async waiting(status: DeletionStatus) {
    const [first, ...others] = [...this.requests.values()].filter((one) => one.status === status);
    return first ? { count: others.length + 1, first } : { count: 0 };
  }

  async markDeactivated(userId: string, at: Date): Promise<void> {
    const known = this.requests.get(userId);
    if (known) this.requests.set(userId, { ...known, status: 'deactivated', deactivatedAt: at });
  }

  async markDeleted(userId: string, at: Date): Promise<void> {
    const known = this.requests.get(userId);
    if (!known) return;
    const kept = { ...known, status: 'deleted' as const, deletedAt: at };
    delete kept.email;
    delete kept.reason;
    this.requests.set(userId, kept);
  }
}

@Injectable()
export class MongoAccountDeletionRepository implements AccountDeletionRepository {
  constructor(
    @InjectModel(AccountDeletionRequest.name, 'DATABASE_CONNECTION')
    private readonly model: Model<AccountDeletionRequest>,
  ) {}

  find(userId: string): Promise<AccountDeletionRequest | null> {
    return this.model.findOne({ userId }).lean<AccountDeletionRequest>().exec();
  }

  async addOnce(request: AccountDeletionRequest): Promise<AccountDeletionRequest> {
    try {
      await this.model.create(request);
      return request;
    } catch (error) {
      // 11000: there is one already.
      if ((error as { code?: number }).code !== 11000) throw error;
      return (await this.find(request.userId)) ?? request;
    }
  }

  async search({ text, statuses, newestFirst, before, total }: DeletionSearch) {
    const wanted: FilterQuery<AccountDeletionRequest> = {
      status: { $in: statuses },
      ...(text
        ? { $or: [{ email: containing(text) }, { reason: containing(text) }, { userId: text }] }
        : {}),
    };
    const after = before && { [newestFirst ? '$lt' : '$gt']: cursorId(before) };
    const [values, count] = await Promise.all([
      this.model
        .find(after ? { $and: [wanted, { _id: after }] } : wanted)
        .sort({ _id: newestFirst ? -1 : 1 })
        .limit(PAGE + 1)
        .lean()
        .exec(),
      total ? this.model.countDocuments(wanted).exec() : undefined,
    ]);
    return toPage(values, ({ _id }) => _id.toString(), count);
  }

  async waiting(status: DeletionStatus) {
    const [count, first] = await Promise.all([
      this.model.countDocuments({ status }).exec(),
      this.model.findOne({ status }).sort({ _id: 1 }).lean<AccountDeletionRequest>().exec(),
    ]);
    return { count, ...(first ? { first } : {}) };
  }

  async markDeactivated(userId: string, at: Date): Promise<void> {
    await this.model.updateOne({ userId }, { $set: { status: 'deactivated', deactivatedAt: at } });
  }

  async markDeleted(userId: string, at: Date): Promise<void> {
    await this.model.updateOne(
      { userId },
      { $set: { status: 'deleted', deletedAt: at }, $unset: { email: 1, reason: 1 } },
    );
  }
}
