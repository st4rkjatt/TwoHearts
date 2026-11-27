import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { randomUUID } from 'node:crypto';

import { Couple, CoupleDocument, CoupleStatus } from './couple.schema';

export const COUPLES_REPOSITORY = Symbol('COUPLES_REPOSITORY');

export interface StoredCouple {
  id: string;
  userIds: string[];
  status: CoupleStatus;
  createdByUserId: string;
  pairingCodeHash: string;
  pairingCodeExpiresAt: Date;
  pairingCodeConsumedAt?: Date;
  connectedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreatePendingCouple {
  ownerUserId: string;
  pairingCodeHash: string;
  pairingCodeExpiresAt: Date;
}

function toStoredCouple(value: CoupleDocument | Record<string, unknown>): StoredCouple {
  const raw = value as CoupleDocument & Record<string, unknown>;
  return {
    id: raw._id?.toString() ?? String(raw.id),
    userIds: Array.isArray(raw.userIds) ? raw.userIds.map(String) : [],
    status: raw.status as CoupleStatus,
    createdByUserId: String(raw.createdByUserId),
    pairingCodeHash: String(raw.pairingCodeHash),
    pairingCodeExpiresAt:
      raw.pairingCodeExpiresAt instanceof Date ? raw.pairingCodeExpiresAt : new Date(0),
    ...(raw.pairingCodeConsumedAt instanceof Date
      ? { pairingCodeConsumedAt: raw.pairingCodeConsumedAt }
      : {}),
    ...(raw.connectedAt instanceof Date ? { connectedAt: raw.connectedAt } : {}),
    createdAt: raw.createdAt instanceof Date ? raw.createdAt : new Date(0),
    updatedAt: raw.updatedAt instanceof Date ? raw.updatedAt : new Date(0),
  };
}

export interface CouplesRepository {
  findById(id: string): Promise<StoredCouple | undefined>;
  findActiveByUserId(userId: string): Promise<StoredCouple | undefined>;
  findByPairingCodeHash(pairingCodeHash: string): Promise<StoredCouple | undefined>;
  createPending(input: CreatePendingCouple): Promise<StoredCouple>;
  rotatePairingCode(
    id: string,
    pairingCodeHash: string,
    pairingCodeExpiresAt: Date,
    now: Date,
  ): Promise<StoredCouple | undefined>;
  consumePairingCode(
    pairingCodeHash: string,
    joiningUserId: string,
    now: Date,
  ): Promise<StoredCouple | undefined>;
  markUnpaired(id: string, now: Date): Promise<StoredCouple | undefined>;
}

@Injectable()
export class InMemoryCouplesRepository implements CouplesRepository {
  private readonly couples = new Map<string, StoredCouple>();

  async findById(id: string): Promise<StoredCouple | undefined> {
    return this.couples.get(id);
  }

  async findActiveByUserId(userId: string): Promise<StoredCouple | undefined> {
    return [...this.couples.values()].find(
      (couple) => couple.status !== 'unpaired' && couple.userIds.includes(userId),
    );
  }

  async findByPairingCodeHash(pairingCodeHash: string): Promise<StoredCouple | undefined> {
    return [...this.couples.values()].find((couple) => couple.pairingCodeHash === pairingCodeHash);
  }

  async createPending(input: CreatePendingCouple): Promise<StoredCouple> {
    const now = new Date();
    const couple: StoredCouple = {
      id: randomUUID(),
      userIds: [input.ownerUserId],
      status: 'pending',
      createdByUserId: input.ownerUserId,
      pairingCodeHash: input.pairingCodeHash,
      pairingCodeExpiresAt: input.pairingCodeExpiresAt,
      createdAt: now,
      updatedAt: now,
    };
    this.couples.set(couple.id, couple);
    return couple;
  }

  async consumePairingCode(
    pairingCodeHash: string,
    joiningUserId: string,
    now: Date,
  ): Promise<StoredCouple | undefined> {
    const couple = [...this.couples.values()].find(
      (candidate) =>
        candidate.pairingCodeHash === pairingCodeHash &&
        candidate.status === 'pending' &&
        candidate.userIds.length === 1 &&
        !candidate.pairingCodeConsumedAt &&
        candidate.pairingCodeExpiresAt.getTime() > now.getTime() &&
        !candidate.userIds.includes(joiningUserId),
    );
    if (!couple) return undefined;
    const updated = {
      ...couple,
      userIds: [...couple.userIds, joiningUserId],
      status: 'connected' as const,
      pairingCodeConsumedAt: now,
      connectedAt: now,
      updatedAt: now,
    };
    this.couples.set(couple.id, updated);
    return updated;
  }

  async rotatePairingCode(
    id: string,
    pairingCodeHash: string,
    pairingCodeExpiresAt: Date,
    now: Date,
  ): Promise<StoredCouple | undefined> {
    const couple = this.couples.get(id);
    if (!couple || couple.status !== 'pending') return undefined;
    const updated = {
      ...couple,
      pairingCodeHash,
      pairingCodeExpiresAt,
      pairingCodeConsumedAt: undefined,
      updatedAt: now,
    };
    this.couples.set(id, updated);
    return updated;
  }

  async markUnpaired(id: string, now: Date): Promise<StoredCouple | undefined> {
    const couple = this.couples.get(id);
    if (!couple) return undefined;
    const updated = { ...couple, status: 'unpaired' as const, updatedAt: now };
    this.couples.set(id, updated);
    return updated;
  }
}

@Injectable()
export class MongoCouplesRepository implements CouplesRepository {
  constructor(
    @InjectModel(Couple.name, 'DATABASE_CONNECTION') private readonly model: Model<Couple>,
  ) {}

  private selectPrivateFields(query: ReturnType<Model<Couple>['findOne']>) {
    return query
      .select('+pairingCodeHash +pairingCodeExpiresAt +pairingCodeConsumedAt')
      .lean()
      .exec();
  }

  async findById(id: string): Promise<StoredCouple | undefined> {
    const value = await this.selectPrivateFields(this.model.findById(id));
    return value ? toStoredCouple(value) : undefined;
  }

  async findActiveByUserId(userId: string): Promise<StoredCouple | undefined> {
    const value = await this.selectPrivateFields(
      this.model.findOne({ userIds: userId, status: { $in: ['pending', 'connected'] } }),
    );
    return value ? toStoredCouple(value) : undefined;
  }

  async findByPairingCodeHash(pairingCodeHash: string): Promise<StoredCouple | undefined> {
    const value = await this.selectPrivateFields(this.model.findOne({ pairingCodeHash }));
    return value ? toStoredCouple(value) : undefined;
  }

  async createPending(input: CreatePendingCouple): Promise<StoredCouple> {
    const created = await this.model.create({
      userIds: [input.ownerUserId],
      status: 'pending',
      createdByUserId: input.ownerUserId,
      pairingCodeHash: input.pairingCodeHash,
      pairingCodeExpiresAt: input.pairingCodeExpiresAt,
    });
    return toStoredCouple(created);
  }

  async consumePairingCode(
    pairingCodeHash: string,
    joiningUserId: string,
    now: Date,
  ): Promise<StoredCouple | undefined> {
    const value = await this.model
      .findOneAndUpdate(
        {
          pairingCodeHash,
          status: 'pending',
          pairingCodeExpiresAt: { $gt: now },
          pairingCodeConsumedAt: { $exists: false },
          userIds: { $size: 1, $ne: joiningUserId },
        },
        {
          $push: { userIds: joiningUserId },
          $set: { status: 'connected', pairingCodeConsumedAt: now, connectedAt: now },
        },
        { new: true },
      )
      .select('+pairingCodeHash +pairingCodeExpiresAt +pairingCodeConsumedAt')
      .lean()
      .exec();
    return value ? toStoredCouple(value) : undefined;
  }

  async rotatePairingCode(
    id: string,
    pairingCodeHash: string,
    pairingCodeExpiresAt: Date,
    now: Date,
  ): Promise<StoredCouple | undefined> {
    const value = await this.model
      .findOneAndUpdate(
        { _id: id, status: 'pending' },
        {
          $set: { pairingCodeHash, pairingCodeExpiresAt, updatedAt: now },
          $unset: { pairingCodeConsumedAt: 1 },
        },
        { new: true },
      )
      .select('+pairingCodeHash +pairingCodeExpiresAt +pairingCodeConsumedAt')
      .lean()
      .exec();
    return value ? toStoredCouple(value) : undefined;
  }

  async markUnpaired(id: string, now: Date): Promise<StoredCouple | undefined> {
    const value = await this.model
      .findByIdAndUpdate(id, { $set: { status: 'unpaired', updatedAt: now } }, { new: true })
      .select('+pairingCodeHash +pairingCodeExpiresAt +pairingCodeConsumedAt')
      .lean()
      .exec();
    return value ? toStoredCouple(value) : undefined;
  }
}
