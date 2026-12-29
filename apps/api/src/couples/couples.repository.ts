import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { randomUUID } from 'node:crypto';

import { byDay, countByDay, type DayCount, perIndiaDay } from '../common/india-days';
import {
  Couple,
  CoupleDocument,
  CoupleInviteKind,
  CoupleJoinRequest,
  CoupleStatus,
} from './couple.schema';

export const COUPLES_REPOSITORY = Symbol('COUPLES_REPOSITORY');

export interface StoredCouple {
  id: string;
  userIds: string[];
  status: CoupleStatus;
  createdByUserId: string;
  inviteKind: CoupleInviteKind;
  pairingCodeHash: string;
  inviteTokenHash?: string;
  /** The end of the whole invite, not of the code: see couple.schema.ts. */
  pairingCodeExpiresAt: Date;
  codeExpiresAt?: Date;
  linkExpiresAt?: Date;
  pairingCodeConsumedAt?: Date;
  inviteFailedAttempts: number;
  declinedUserIds: string[];
  joinRequest?: CoupleJoinRequest;
  connectedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreatePendingCouple {
  ownerUserId: string;
  inviteKind?: CoupleInviteKind;
  pairingCodeHash: string;
  inviteTokenHash?: string;
  pairingCodeExpiresAt: Date;
  codeExpiresAt?: Date;
  linkExpiresAt?: Date;
}

export interface RotatePendingCouple {
  inviteKind?: CoupleInviteKind;
  inviteTokenHash?: string;
  codeExpiresAt?: Date;
  linkExpiresAt?: Date;
}

export function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  );
}

const PRIVATE_SELECT =
  '+pairingCodeHash +inviteTokenHash +pairingCodeExpiresAt +codeExpiresAt +linkExpiresAt +pairingCodeConsumedAt +inviteFailedAttempts +declinedUserIds +joinRequest';

function toJoinRequest(value: unknown): CoupleJoinRequest | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.userId !== 'string') return undefined;
  const requestedAt =
    raw.requestedAt instanceof Date
      ? raw.requestedAt
      : typeof raw.requestedAt === 'string'
        ? new Date(raw.requestedAt)
        : new Date(0);
  const expiresAt =
    raw.expiresAt instanceof Date
      ? raw.expiresAt
      : typeof raw.expiresAt === 'string'
        ? new Date(raw.expiresAt)
        : new Date(0);
  const source =
    raw.source === 'link' || raw.source === 'qr' || raw.source === 'code' ? raw.source : 'code';
  return {
    userId: raw.userId,
    requestedAt,
    matchCode: typeof raw.matchCode === 'string' ? raw.matchCode : '',
    matchEmoji: typeof raw.matchEmoji === 'string' ? raw.matchEmoji : '🌹',
    source,
    expiresAt,
  };
}

function toStoredCouple(value: Couple | Record<string, unknown>): StoredCouple {
  const raw = value as CoupleDocument & Record<string, unknown>;
  const joinRequest = toJoinRequest(raw.joinRequest);
  return {
    id: raw._id?.toString() ?? String(raw.id),
    userIds: Array.isArray(raw.userIds) ? raw.userIds.map(String) : [],
    status: raw.status as CoupleStatus,
    createdByUserId: String(raw.createdByUserId),
    inviteKind: raw.inviteKind === 'standard' ? 'standard' : 'legacy',
    pairingCodeHash: typeof raw.pairingCodeHash === 'string' ? raw.pairingCodeHash : '',
    ...(typeof raw.inviteTokenHash === 'string' ? { inviteTokenHash: raw.inviteTokenHash } : {}),
    pairingCodeExpiresAt:
      raw.pairingCodeExpiresAt instanceof Date ? raw.pairingCodeExpiresAt : new Date(0),
    ...(raw.codeExpiresAt instanceof Date ? { codeExpiresAt: raw.codeExpiresAt } : {}),
    ...(raw.linkExpiresAt instanceof Date ? { linkExpiresAt: raw.linkExpiresAt } : {}),
    ...(raw.pairingCodeConsumedAt instanceof Date
      ? { pairingCodeConsumedAt: raw.pairingCodeConsumedAt }
      : {}),
    inviteFailedAttempts:
      typeof raw.inviteFailedAttempts === 'number' ? raw.inviteFailedAttempts : 0,
    declinedUserIds: Array.isArray(raw.declinedUserIds) ? raw.declinedUserIds.map(String) : [],
    ...(joinRequest ? { joinRequest } : {}),
    ...(raw.connectedAt instanceof Date ? { connectedAt: raw.connectedAt } : {}),
    createdAt: raw.createdAt instanceof Date ? raw.createdAt : new Date(0),
    updatedAt: raw.updatedAt instanceof Date ? raw.updatedAt : new Date(0),
  };
}

export interface CouplesRepository {
  /** The connected couples of these people. */
  connectedAmong(userIds: string[]): Promise<StoredCouple[]>;
  /** Who of these is connected now or was before. */
  everConnectedAmong(userIds: string[]): Promise<Set<string>>;
  countConnected(): Promise<number>;
  /** How many couples connected on each day in India since then, also those that ended since. */
  connectedByDay(from: Date): Promise<Map<string, number>>;
  findById(id: string): Promise<StoredCouple | undefined>;
  findActiveByUserId(userId: string): Promise<StoredCouple | undefined>;
  findByPairingCodeHash(pairingCodeHash: string): Promise<StoredCouple | undefined>;
  findByInviteTokenHash(inviteTokenHash: string): Promise<StoredCouple | undefined>;
  findPendingByJoinRequestUserId(userId: string): Promise<StoredCouple | undefined>;
  createPending(input: CreatePendingCouple): Promise<StoredCouple>;
  rotatePairingCode(
    id: string,
    pairingCodeHash: string,
    pairingCodeExpiresAt: Date,
    now: Date,
    extras?: RotatePendingCouple,
  ): Promise<StoredCouple | undefined>;
  consumePairingCode(
    pairingCodeHash: string,
    joiningUserId: string,
    now: Date,
  ): Promise<StoredCouple | undefined>;
  setJoinRequest(
    id: string,
    request: CoupleJoinRequest,
    now: Date,
  ): Promise<StoredCouple | undefined>;
  clearJoinRequest(
    id: string,
    requesterUserId: string,
    options: { addDeclined?: boolean; burnInvite?: boolean },
    now: Date,
  ): Promise<StoredCouple | undefined>;
  incrementFailedAttempts(
    id: string,
    maxAttempts: number,
    now: Date,
  ): Promise<{ burned: boolean; attempts: number }>;
  approveJoinRequest(
    id: string,
    ownerUserId: string,
    requesterUserId: string,
    now: Date,
  ): Promise<StoredCouple | undefined>;
  markUnpaired(id: string, now: Date): Promise<StoredCouple | undefined>;
  /** The newest record that has both in it: as a couple, or one asking the other. */
  findMeeting(oneId: string, otherId: string): Promise<StoredCouple | undefined>;
}

@Injectable()
export class InMemoryCouplesRepository implements CouplesRepository {
  private readonly couples = new Map<string, StoredCouple>();

  async connectedAmong(userIds: string[]): Promise<StoredCouple[]> {
    return [...this.couples.values()].filter(
      ({ status, userIds: two }) =>
        status === 'connected' && two.some((id) => userIds.includes(id)),
    );
  }

  async everConnectedAmong(userIds: string[]): Promise<Set<string>> {
    return new Set(
      [...this.couples.values()]
        .filter(({ connectedAt }) => connectedAt)
        .flatMap(({ userIds: two }) => two.filter((id) => userIds.includes(id))),
    );
  }

  async countConnected(): Promise<number> {
    return [...this.couples.values()].filter(({ status }) => status === 'connected').length;
  }

  async connectedByDay(from: Date): Promise<Map<string, number>> {
    return countByDay(
      [...this.couples.values()].flatMap(({ connectedAt }) =>
        connectedAt && connectedAt >= from ? [connectedAt] : [],
      ),
    );
  }

  async findById(id: string): Promise<StoredCouple | undefined> {
    return this.couples.get(id);
  }

  async findActiveByUserId(userId: string): Promise<StoredCouple | undefined> {
    return [...this.couples.values()].find(
      (couple) => couple.status !== 'unpaired' && couple.userIds.includes(userId),
    );
  }

  async findByPairingCodeHash(pairingCodeHash: string): Promise<StoredCouple | undefined> {
    const matches = [...this.couples.values()].filter(
      (couple) => couple.pairingCodeHash === pairingCodeHash,
    );
    return matches.find((couple) => couple.status === 'pending') ?? matches[0];
  }

  async findByInviteTokenHash(inviteTokenHash: string): Promise<StoredCouple | undefined> {
    return [...this.couples.values()].find(
      (couple) => couple.status === 'pending' && couple.inviteTokenHash === inviteTokenHash,
    );
  }

  async findPendingByJoinRequestUserId(userId: string): Promise<StoredCouple | undefined> {
    const now = Date.now();
    return [...this.couples.values()].find(
      (couple) =>
        couple.status === 'pending' &&
        couple.pairingCodeExpiresAt.getTime() > now &&
        couple.joinRequest?.userId === userId &&
        couple.joinRequest.expiresAt.getTime() > now,
    );
  }

  async createPending(input: CreatePendingCouple): Promise<StoredCouple> {
    const activeCollision = [...this.couples.values()].some(
      (c) =>
        c.status === 'pending' &&
        (c.pairingCodeHash === input.pairingCodeHash ||
          (input.inviteTokenHash && c.inviteTokenHash === input.inviteTokenHash)),
    );
    if (activeCollision) {
      const err = new Error('Duplicate key') as Error & { code: number };
      err.code = 11000;
      throw err;
    }
    const memberCollision = [...this.couples.values()].some(
      (c) => c.status !== 'unpaired' && c.userIds.includes(input.ownerUserId),
    );
    if (memberCollision) {
      const err = new Error('Duplicate active member') as Error & { code: number };
      err.code = 11000;
      throw err;
    }
    const now = new Date();
    const couple: StoredCouple = {
      id: randomUUID(),
      userIds: [input.ownerUserId],
      status: 'pending',
      createdByUserId: input.ownerUserId,
      inviteKind: input.inviteKind ?? 'legacy',
      pairingCodeHash: input.pairingCodeHash,
      ...(input.inviteTokenHash ? { inviteTokenHash: input.inviteTokenHash } : {}),
      pairingCodeExpiresAt: input.pairingCodeExpiresAt,
      ...(input.codeExpiresAt ? { codeExpiresAt: input.codeExpiresAt } : {}),
      ...(input.linkExpiresAt ? { linkExpiresAt: input.linkExpiresAt } : {}),
      inviteFailedAttempts: 0,
      declinedUserIds: [],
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
    const updated: StoredCouple = {
      ...couple,
      userIds: [...couple.userIds, joiningUserId],
      status: 'connected',
      inviteTokenHash: undefined,
      joinRequest: undefined,
      declinedUserIds: [],
      inviteFailedAttempts: 0,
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
    extras?: RotatePendingCouple,
  ): Promise<StoredCouple | undefined> {
    const couple = this.couples.get(id);
    if (!couple || couple.status !== 'pending') return undefined;
    const collision = [...this.couples.values()].some(
      (c) =>
        c.id !== id &&
        c.status === 'pending' &&
        (c.pairingCodeHash === pairingCodeHash ||
          (extras?.inviteTokenHash && c.inviteTokenHash === extras.inviteTokenHash)),
    );
    if (collision) {
      const err = new Error('Duplicate key') as Error & { code: number };
      err.code = 11000;
      throw err;
    }
    const updated: StoredCouple = {
      ...couple,
      inviteKind: extras?.inviteKind ?? 'legacy',
      pairingCodeHash,
      inviteTokenHash: extras?.inviteTokenHash,
      pairingCodeExpiresAt,
      codeExpiresAt: extras?.codeExpiresAt,
      linkExpiresAt: extras?.linkExpiresAt,
      pairingCodeConsumedAt: undefined,
      inviteFailedAttempts: 0,
      declinedUserIds: [],
      joinRequest: undefined,
      updatedAt: now,
    };
    this.couples.set(id, updated);
    return updated;
  }

  async setJoinRequest(
    id: string,
    request: CoupleJoinRequest,
    now: Date,
  ): Promise<StoredCouple | undefined> {
    const couple = this.couples.get(id);
    if (!couple || couple.status !== 'pending') return undefined;
    if (couple.pairingCodeExpiresAt.getTime() <= now.getTime()) return undefined;
    if (couple.userIds.includes(request.userId)) return undefined;
    if (couple.declinedUserIds.includes(request.userId)) return undefined;
    const activeReq = couple.joinRequest;
    if (
      activeReq &&
      activeReq.expiresAt.getTime() > now.getTime() &&
      activeReq.userId !== request.userId
    ) {
      return undefined;
    }
    const updated: StoredCouple = {
      ...couple,
      joinRequest: request,
      // A request that was made in time keeps its own time, even past the end of the invite.
      pairingCodeExpiresAt: new Date(
        Math.max(couple.pairingCodeExpiresAt.getTime(), request.expiresAt.getTime()),
      ),
      updatedAt: now,
    };
    this.couples.set(id, updated);
    return updated;
  }

  async clearJoinRequest(
    id: string,
    requesterUserId: string,
    options: { addDeclined?: boolean; burnInvite?: boolean },
    now: Date,
  ): Promise<StoredCouple | undefined> {
    const couple = this.couples.get(id);
    if (!couple || couple.status !== 'pending') return undefined;
    if (couple.joinRequest?.userId !== requesterUserId) return undefined;
    const declinedUserIds =
      options.addDeclined && !couple.declinedUserIds.includes(requesterUserId)
        ? [...couple.declinedUserIds, requesterUserId]
        : couple.declinedUserIds;
    const updated: StoredCouple = options.burnInvite
      ? {
          ...couple,
          status: 'unpaired',
          pairingCodeHash: '',
          inviteTokenHash: undefined,
          joinRequest: undefined,
          declinedUserIds,
          updatedAt: now,
        }
      : {
          ...couple,
          joinRequest: undefined,
          declinedUserIds,
          updatedAt: now,
        };
    this.couples.set(id, updated);
    return updated;
  }

  async incrementFailedAttempts(
    id: string,
    maxAttempts: number,
    now: Date,
  ): Promise<{ burned: boolean; attempts: number }> {
    const couple = this.couples.get(id);
    if (!couple || couple.status !== 'pending') return { burned: false, attempts: 0 };
    const attempts = couple.inviteFailedAttempts + 1;
    const burned = attempts >= maxAttempts;
    this.couples.set(id, {
      ...couple,
      inviteFailedAttempts: attempts,
      ...(burned
        ? {
            status: 'unpaired' as const,
            pairingCodeHash: '',
            inviteTokenHash: undefined,
            joinRequest: undefined,
          }
        : {}),
      updatedAt: now,
    });
    return { burned, attempts };
  }

  async approveJoinRequest(
    id: string,
    ownerUserId: string,
    requesterUserId: string,
    now: Date,
  ): Promise<StoredCouple | undefined> {
    const couple = this.couples.get(id);
    if (
      !couple ||
      couple.status !== 'pending' ||
      couple.createdByUserId !== ownerUserId ||
      couple.userIds.length !== 1 ||
      couple.userIds.includes(requesterUserId) ||
      couple.pairingCodeExpiresAt.getTime() <= now.getTime() ||
      couple.joinRequest?.userId !== requesterUserId ||
      couple.joinRequest.expiresAt.getTime() <= now.getTime()
    ) {
      return undefined;
    }
    const updated: StoredCouple = {
      ...couple,
      userIds: [...couple.userIds, requesterUserId],
      status: 'connected',
      pairingCodeHash: '',
      inviteTokenHash: undefined,
      joinRequest: undefined,
      declinedUserIds: [],
      inviteFailedAttempts: 0,
      pairingCodeConsumedAt: now,
      connectedAt: now,
      updatedAt: now,
    };
    this.couples.set(id, updated);
    return updated;
  }

  async markUnpaired(id: string, now: Date): Promise<StoredCouple | undefined> {
    const couple = this.couples.get(id);
    if (!couple) return undefined;
    const updated: StoredCouple = {
      ...couple,
      status: 'unpaired',
      pairingCodeHash: '',
      inviteTokenHash: undefined,
      joinRequest: undefined,
      declinedUserIds: [],
      inviteFailedAttempts: 0,
      updatedAt: now,
    };
    this.couples.set(id, updated);
    return updated;
  }

  async findMeeting(oneId: string, otherId: string): Promise<StoredCouple | undefined> {
    const asked = (couple: StoredCouple, ownerId: string, requesterId: string) =>
      couple.createdByUserId === ownerId &&
      (couple.joinRequest?.userId === requesterId || couple.declinedUserIds.includes(requesterId));
    return [...this.couples.values()]
      .filter(
        (couple) =>
          (couple.userIds.includes(oneId) && couple.userIds.includes(otherId)) ||
          asked(couple, oneId, otherId) ||
          asked(couple, otherId, oneId),
      )
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0];
  }
}

@Injectable()
export class MongoCouplesRepository implements CouplesRepository {
  constructor(
    @InjectModel(Couple.name, 'DATABASE_CONNECTION') private readonly model: Model<Couple>,
  ) {}

  private selectPrivateFields(query: ReturnType<Model<Couple>['findOne']>) {
    return query.select(PRIVATE_SELECT).lean().exec();
  }

  async connectedAmong(userIds: string[]): Promise<StoredCouple[]> {
    const values = await this.model
      .find({ status: 'connected', userIds: { $in: userIds } })
      .lean()
      .exec();
    return values.map(toStoredCouple);
  }

  async everConnectedAmong(userIds: string[]): Promise<Set<string>> {
    const values = await this.model
      .find({ userIds: { $in: userIds }, connectedAt: { $exists: true } })
      .select('userIds')
      .lean()
      .exec();
    return new Set(values.flatMap(({ userIds: two }) => two.map(String)));
  }

  countConnected(): Promise<number> {
    return this.model.countDocuments({ status: 'connected' }).exec();
  }

  async connectedByDay(from: Date): Promise<Map<string, number>> {
    return byDay(
      await this.model
        .aggregate<DayCount>([
          { $match: { connectedAt: { $gte: from } } },
          perIndiaDay('$connectedAt'),
        ])
        .exec(),
    );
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
    const pending = await this.selectPrivateFields(
      this.model.findOne({ pairingCodeHash, status: 'pending' }),
    );
    if (pending) return toStoredCouple(pending);
    const any = await this.selectPrivateFields(this.model.findOne({ pairingCodeHash }));
    return any ? toStoredCouple(any) : undefined;
  }

  async findByInviteTokenHash(inviteTokenHash: string): Promise<StoredCouple | undefined> {
    const value = await this.selectPrivateFields(
      this.model.findOne({ inviteTokenHash, status: 'pending' }),
    );
    return value ? toStoredCouple(value) : undefined;
  }

  async findPendingByJoinRequestUserId(userId: string): Promise<StoredCouple | undefined> {
    const now = new Date();
    const value = await this.selectPrivateFields(
      this.model.findOne({
        status: 'pending',
        pairingCodeExpiresAt: { $gt: now },
        'joinRequest.userId': userId,
        'joinRequest.expiresAt': { $gt: now },
      }),
    );
    return value ? toStoredCouple(value) : undefined;
  }

  async createPending(input: CreatePendingCouple): Promise<StoredCouple> {
    const created = await this.model.create({
      userIds: [input.ownerUserId],
      status: 'pending',
      createdByUserId: input.ownerUserId,
      inviteKind: input.inviteKind ?? 'legacy',
      pairingCodeHash: input.pairingCodeHash,
      ...(input.inviteTokenHash ? { inviteTokenHash: input.inviteTokenHash } : {}),
      pairingCodeExpiresAt: input.pairingCodeExpiresAt,
      ...(input.codeExpiresAt ? { codeExpiresAt: input.codeExpiresAt } : {}),
      ...(input.linkExpiresAt ? { linkExpiresAt: input.linkExpiresAt } : {}),
      inviteFailedAttempts: 0,
      declinedUserIds: [],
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
          $unset: {
            inviteTokenHash: 1,
            joinRequest: 1,
            declinedUserIds: 1,
            inviteFailedAttempts: 1,
          },
        },
        { returnDocument: 'after' },
      )
      .select(PRIVATE_SELECT)
      .lean()
      .exec();
    return value ? toStoredCouple(value) : undefined;
  }

  async rotatePairingCode(
    id: string,
    pairingCodeHash: string,
    pairingCodeExpiresAt: Date,
    now: Date,
    extras?: RotatePendingCouple,
  ): Promise<StoredCouple | undefined> {
    const setFields: Record<string, unknown> = {
      inviteKind: extras?.inviteKind ?? 'legacy',
      pairingCodeHash,
      pairingCodeExpiresAt,
      inviteFailedAttempts: 0,
      declinedUserIds: [],
      updatedAt: now,
    };
    const unsetFields: Record<string, 1> = {
      pairingCodeConsumedAt: 1,
      joinRequest: 1,
    };
    if (extras?.inviteTokenHash) {
      setFields.inviteTokenHash = extras.inviteTokenHash;
    } else {
      unsetFields.inviteTokenHash = 1;
    }
    for (const key of ['codeExpiresAt', 'linkExpiresAt'] as const) {
      const until = extras?.[key];
      if (until) setFields[key] = until;
      else unsetFields[key] = 1;
    }
    const value = await this.model
      .findOneAndUpdate(
        { _id: id, status: 'pending' },
        {
          $set: setFields,
          $unset: unsetFields,
        },
        { returnDocument: 'after' },
      )
      .select(PRIVATE_SELECT)
      .lean()
      .exec();
    return value ? toStoredCouple(value) : undefined;
  }

  async setJoinRequest(
    id: string,
    request: CoupleJoinRequest,
    now: Date,
  ): Promise<StoredCouple | undefined> {
    const value = await this.model
      .findOneAndUpdate(
        {
          _id: id,
          status: 'pending',
          pairingCodeExpiresAt: { $gt: now },
          userIds: { $size: 1, $ne: request.userId },
          declinedUserIds: { $ne: request.userId },
          $or: [
            { joinRequest: { $exists: false } },
            { 'joinRequest.expiresAt': { $lte: now } },
            { 'joinRequest.userId': request.userId },
          ],
        },
        {
          $set: { joinRequest: request, updatedAt: now },
          // A request that was made in time keeps its own time, even past the end of the invite.
          $max: { pairingCodeExpiresAt: request.expiresAt },
        },
        { returnDocument: 'after' },
      )
      .select(PRIVATE_SELECT)
      .lean()
      .exec();
    return value ? toStoredCouple(value) : undefined;
  }

  async clearJoinRequest(
    id: string,
    requesterUserId: string,
    options: { addDeclined?: boolean; burnInvite?: boolean },
    now: Date,
  ): Promise<StoredCouple | undefined> {
    const update: Record<string, unknown> = {
      $unset: {
        joinRequest: 1,
        ...(options.burnInvite ? { pairingCodeHash: 1, inviteTokenHash: 1 } : {}),
      },
      $set: {
        updatedAt: now,
        ...(options.burnInvite ? { status: 'unpaired' } : {}),
      },
    };
    if (options.addDeclined) {
      update.$addToSet = { declinedUserIds: requesterUserId };
    }
    const value = await this.model
      .findOneAndUpdate(
        { _id: id, status: 'pending', 'joinRequest.userId': requesterUserId },
        update,
        { returnDocument: 'after' },
      )
      .select(PRIVATE_SELECT)
      .lean()
      .exec();
    return value ? toStoredCouple(value) : undefined;
  }

  async incrementFailedAttempts(
    id: string,
    maxAttempts: number,
    now: Date,
  ): Promise<{ burned: boolean; attempts: number }> {
    const updated = await this.model
      .findOneAndUpdate(
        { _id: id, status: 'pending' },
        { $inc: { inviteFailedAttempts: 1 }, $set: { updatedAt: now } },
        { returnDocument: 'after' },
      )
      .select(PRIVATE_SELECT)
      .lean()
      .exec();
    if (!updated) return { burned: false, attempts: 0 };
    const attempts =
      typeof updated.inviteFailedAttempts === 'number' ? updated.inviteFailedAttempts : 0;
    if (attempts >= maxAttempts) {
      await this.markUnpaired(id, now);
      return { burned: true, attempts };
    }
    return { burned: false, attempts };
  }

  async approveJoinRequest(
    id: string,
    ownerUserId: string,
    requesterUserId: string,
    now: Date,
  ): Promise<StoredCouple | undefined> {
    const value = await this.model
      .findOneAndUpdate(
        {
          _id: id,
          status: 'pending',
          createdByUserId: ownerUserId,
          pairingCodeExpiresAt: { $gt: now },
          'joinRequest.userId': requesterUserId,
          'joinRequest.expiresAt': { $gt: now },
          userIds: { $size: 1, $ne: requesterUserId },
        },
        {
          $push: { userIds: requesterUserId },
          $set: {
            status: 'connected',
            pairingCodeConsumedAt: now,
            connectedAt: now,
            updatedAt: now,
          },
          $unset: {
            pairingCodeHash: 1,
            inviteTokenHash: 1,
            joinRequest: 1,
            declinedUserIds: 1,
            inviteFailedAttempts: 1,
          },
        },
        { returnDocument: 'after' },
      )
      .select(PRIVATE_SELECT)
      .lean()
      .exec();
    return value ? toStoredCouple(value) : undefined;
  }

  async markUnpaired(id: string, now: Date): Promise<StoredCouple | undefined> {
    const value = await this.model
      .findByIdAndUpdate(
        id,
        {
          $set: { status: 'unpaired', updatedAt: now },
          $unset: {
            pairingCodeHash: 1,
            inviteTokenHash: 1,
            joinRequest: 1,
            declinedUserIds: 1,
            inviteFailedAttempts: 1,
          },
        },
        { returnDocument: 'after' },
      )
      .select(PRIVATE_SELECT)
      .lean()
      .exec();
    return value ? toStoredCouple(value) : undefined;
  }

  async findMeeting(oneId: string, otherId: string): Promise<StoredCouple | undefined> {
    const asked = (createdByUserId: string, requesterId: string) => [
      { createdByUserId, 'joinRequest.userId': requesterId },
      { createdByUserId, declinedUserIds: requesterId },
    ];
    const value = await this.model
      .findOne({
        $or: [
          { userIds: { $all: [oneId, otherId] } },
          ...asked(oneId, otherId),
          ...asked(otherId, oneId),
        ],
      })
      .sort({ updatedAt: -1 })
      .select(PRIVATE_SELECT)
      .lean()
      .exec();
    return value ? toStoredCouple(value) : undefined;
  }
}
