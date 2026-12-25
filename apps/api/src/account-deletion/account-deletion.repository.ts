import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { AccountDeletionRequest } from './account-deletion.schema';

export const ACCOUNT_DELETION_REPOSITORY = Symbol('ACCOUNT_DELETION_REPOSITORY');

export interface AccountDeletionRepository {
  find(userId: string): Promise<AccountDeletionRequest | null>;
  /** Keeps the first one: asking again must not move the promised dates. */
  addOnce(request: AccountDeletionRequest): Promise<AccountDeletionRequest>;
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
}
