import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { AccountDeletionRequest } from './account-deletion.schema';

export const ACCOUNT_DELETION_REPOSITORY = Symbol('ACCOUNT_DELETION_REPOSITORY');

export interface AccountDeletionRepository {
  find(userId: string): Promise<AccountDeletionRequest | null>;
  /** Keeps the first one: asking again must not move the promised dates. */
  addOnce(request: AccountDeletionRequest): Promise<AccountDeletionRequest>;
  /** The oldest first. */
  all(): Promise<AccountDeletionRequest[]>;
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

  async all(): Promise<AccountDeletionRequest[]> {
    return [...this.requests.values()].sort((a, b) => +a.requestedAt - +b.requestedAt);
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

  all(): Promise<AccountDeletionRequest[]> {
    return this.model.find().sort({ requestedAt: 1 }).lean<AccountDeletionRequest[]>().exec();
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
