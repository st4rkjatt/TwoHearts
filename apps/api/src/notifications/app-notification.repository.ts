import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { randomUUID } from 'node:crypto';

import {
  AppNotification,
  AppNotificationDocument,
  AppNotificationFilter,
  AppNotificationKind,
  AppNotificationTargetRoute,
} from './app-notification.schema';

export const APP_NOTIFICATIONS_REPOSITORY = Symbol('APP_NOTIFICATIONS_REPOSITORY');

export type StoredAppNotification = {
  id: string;
  userId: string;
  coupleId: string;
  actorUserId: string;
  kind: AppNotificationKind;
  title: string;
  body: string;
  targetRoute: AppNotificationTargetRoute;
  targetParams: Record<string, string>;
  entityId?: string;
  dedupeKey: string;
  readAt?: Date;
  createdAt: Date;
};

export type CreateAppNotification = Omit<StoredAppNotification, 'id' | 'readAt' | 'createdAt'>;

/** All read, or all unread, chat messages of one couple, shown as one row under the newest. */
export type ChatGroup = { newest: StoredAppNotification; count: number };
/** Which chat rows a tap on a group means. What came after `upTo` was not on the screen. */
export type ChatGroupRange = { coupleId: string; upTo: Date; read: boolean };
export const INVITE_SETTLED = 'This request is no longer open.';

export interface AppNotificationsRepository {
  createIdempotent(
    input: CreateAppNotification,
  ): Promise<{ notification: StoredAppNotification; created: boolean }>;
  listForUser(
    userId: string,
    limit: number,
    filter: AppNotificationFilter,
    before?: Date,
  ): Promise<{
    notifications: StoredAppNotification[];
    unreadCount: number;
    nextCursor?: string;
  }>;
  countUnread(userId: string): Promise<number>;
  /** Of one kind, the newest first. */
  unreadOfKind(userId: string, kind: AppNotificationKind): Promise<StoredAppNotification[]>;
  /** Out of every inbox at once, without counting what is left in each. */
  takeBack(kind: AppNotificationKind, entityId: string): Promise<void>;
  /** Every kind but chat, newest first. */
  listOthers(
    userId: string,
    limit: number,
    filter: AppNotificationFilter,
    before?: Date,
  ): Promise<StoredAppNotification[]>;
  chatGroups(userId: string, filter: AppNotificationFilter): Promise<ChatGroup[]>;
  markChatRead(userId: string, range: ChatGroupRange, now: Date): Promise<number>;
  deleteChat(userId: string, range: ChatGroupRange): Promise<number>;
  /** The messages behind the unread rows of these kinds. */
  unreadEntities(userId: string, coupleId: string, kinds: AppNotificationKind[]): Promise<string[]>;
  markReadByEntities(
    userId: string,
    kinds: AppNotificationKind[],
    entityIds: string[],
    now: Date,
  ): Promise<number>;
  /** The row about a request to connect stays as history, without anything left to do. */
  settleInvite(userId: string, coupleId: string, now: Date): Promise<number>;
  markRead(
    userId: string,
    id: string,
    now: Date,
  ): Promise<{ notification?: StoredAppNotification; unreadCount: number }>;
  markReadByEntity(
    userId: string,
    kind: AppNotificationKind,
    entityId: string,
    now: Date,
  ): Promise<number>;
  deleteById(userId: string, id: string): Promise<{ deleted: boolean; unreadCount: number }>;
  deleteRead(userId: string): Promise<{ deletedCount: number; unreadCount: number }>;
  deleteByEntity(
    kind: AppNotificationKind,
    entityId: string,
  ): Promise<Array<{ userId: string; unreadCount: number }>>;
  deleteByEntities(
    kinds: AppNotificationKind[],
    entityIds: string[],
  ): Promise<Array<{ userId: string; unreadCount: number }>>;
  setBodyByEntity(kinds: AppNotificationKind[], entityId: string, body: string): Promise<void>;
  markAllRead(userId: string, now: Date): Promise<{ unreadCount: number; updatedCount: number }>;
}

function toStored(value: AppNotification | Record<string, unknown>): StoredAppNotification {
  const raw = value as AppNotificationDocument & Record<string, unknown>;
  const targetParamsRaw =
    raw.targetParams && typeof raw.targetParams === 'object'
      ? (raw.targetParams as Record<string, unknown>)
      : {};
  const targetParams: Record<string, string> = {};
  for (const [key, val] of Object.entries(targetParamsRaw)) {
    if (typeof val === 'string') targetParams[key] = val;
  }
  const storedRoute = String(raw.targetRoute);
  const isRetiredArena = storedRoute === '/arena';
  // Stored before the chat moved into Talk.
  const isOldChat = storedRoute === '/chat' && targetParams.kind === 'chat';
  return {
    id: raw._id?.toString() ?? String(raw.id),
    userId: String(raw.userId),
    coupleId: String(raw.coupleId),
    actorUserId: String(raw.actorUserId),
    kind: raw.kind as AppNotificationKind,
    title: String(raw.title),
    // Preserve notes on old mood alerts, replacing only the retired default prompt.
    body:
      isRetiredArena && raw.body === 'Tap to enter the Grumpy Arena'
        ? 'View your partner’s mood'
        : String(raw.body),
    targetRoute: isRetiredArena
      ? '/home'
      : isOldChat
        ? '/talk'
        : (storedRoute as AppNotificationTargetRoute),
    targetParams,
    ...(typeof raw.entityId === 'string' ? { entityId: raw.entityId } : {}),
    dedupeKey: String(raw.dedupeKey),
    ...(raw.readAt instanceof Date ? { readAt: raw.readAt } : {}),
    createdAt: raw.createdAt instanceof Date ? raw.createdAt : new Date(0),
  };
}

function matchesFilter(item: StoredAppNotification, filter: AppNotificationFilter): boolean {
  if (filter === 'unread') return !item.readAt;
  if (filter === 'drawing') return item.kind === 'drawing';
  if (filter === 'notes') {
    return item.kind === 'love-note' || item.kind === 'chat' || item.kind === 'reaction';
  }
  if (filter === 'moods') {
    return item.kind === 'mood' || item.kind === 'interaction';
  }
  if (filter === 'partner') {
    return item.kind === 'pairing';
  }
  return true;
}

/** Which rows of the chat a filter still shows. */
const chatShown = (filter: AppNotificationFilter): boolean =>
  filter === 'all' || filter === 'unread' || filter === 'notes';

function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: number }).code === 11000;
}

@Injectable()
export class InMemoryAppNotificationsRepository implements AppNotificationsRepository {
  private readonly items = new Map<string, StoredAppNotification>();

  async createIdempotent(input: CreateAppNotification) {
    const existing = [...this.items.values()].find(
      (item) => item.userId === input.userId && item.dedupeKey === input.dedupeKey,
    );
    if (existing) return { notification: existing, created: false };
    const notification: StoredAppNotification = {
      ...input,
      id: randomUUID(),
      createdAt: new Date(),
    };
    this.items.set(notification.id, notification);
    return { notification, created: true };
  }

  async listForUser(userId: string, limit: number, filter: AppNotificationFilter, before?: Date) {
    const userItems = [...this.items.values()]
      .filter((item) => item.userId === userId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    const unreadCount = userItems.filter((item) => !item.readAt).length;
    const filtered = userItems.filter(
      (item) =>
        matchesFilter(item, filter) && (!before || item.createdAt.getTime() < before.getTime()),
    );
    const hasMore = filtered.length > limit;
    const notifications = filtered.slice(0, limit);
    const nextCursor = hasMore ? notifications.at(-1)?.createdAt.toISOString() : undefined;
    return { notifications, unreadCount, ...(nextCursor ? { nextCursor } : {}) };
  }

  async countUnread(userId: string) {
    return [...this.items.values()].filter((item) => item.userId === userId && !item.readAt).length;
  }

  async unreadOfKind(userId: string, kind: AppNotificationKind) {
    return this.ofUser(userId).filter((item) => item.kind === kind && !item.readAt);
  }

  async takeBack(kind: AppNotificationKind, entityId: string) {
    for (const [id, item] of this.items)
      if (item.kind === kind && item.entityId === entityId) this.items.delete(id);
  }

  private ofUser(userId: string): StoredAppNotification[] {
    return [...this.items.values()]
      .filter((item) => item.userId === userId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }

  private inChatRange(userId: string, { coupleId, upTo, read }: ChatGroupRange) {
    return this.ofUser(userId).filter(
      (item) =>
        item.kind === 'chat' &&
        item.coupleId === coupleId &&
        Boolean(item.readAt) === read &&
        item.createdAt.getTime() <= upTo.getTime(),
    );
  }

  async listOthers(userId: string, limit: number, filter: AppNotificationFilter, before?: Date) {
    return this.ofUser(userId)
      .filter(
        (item) =>
          item.kind !== 'chat' &&
          matchesFilter(item, filter) &&
          (!before || item.createdAt.getTime() < before.getTime()),
      )
      .slice(0, limit);
  }

  async chatGroups(userId: string, filter: AppNotificationFilter) {
    const groups = new Map<string, ChatGroup>();
    for (const item of this.ofUser(userId)) {
      if (item.kind !== 'chat' || !chatShown(filter) || !matchesFilter(item, filter)) continue;
      const key = `${item.coupleId}:${Boolean(item.readAt)}`;
      const group = groups.get(key);
      if (group) group.count += 1;
      else groups.set(key, { newest: item, count: 1 });
    }
    return [...groups.values()];
  }

  async markChatRead(userId: string, range: ChatGroupRange, now: Date) {
    for (const item of this.inChatRange(userId, { ...range, read: false }))
      this.items.set(item.id, { ...item, readAt: now });
    return this.countUnread(userId);
  }

  async deleteChat(userId: string, range: ChatGroupRange) {
    for (const item of this.inChatRange(userId, range)) this.items.delete(item.id);
    return this.countUnread(userId);
  }

  async unreadEntities(userId: string, coupleId: string, kinds: AppNotificationKind[]) {
    return this.ofUser(userId).flatMap((item) =>
      kinds.includes(item.kind) && item.coupleId === coupleId && !item.readAt && item.entityId
        ? [item.entityId]
        : [],
    );
  }

  async markReadByEntities(
    userId: string,
    kinds: AppNotificationKind[],
    entityIds: string[],
    now: Date,
  ) {
    const wanted = new Set(entityIds);
    for (const item of this.ofUser(userId))
      if (kinds.includes(item.kind) && item.entityId && wanted.has(item.entityId) && !item.readAt)
        this.items.set(item.id, { ...item, readAt: now });
    return this.countUnread(userId);
  }

  async settleInvite(userId: string, coupleId: string, now: Date) {
    for (const item of this.ofUser(userId))
      if (item.entityId === coupleId && item.targetParams.kind === 'invite_request')
        this.items.set(item.id, {
          ...item,
          body: INVITE_SETTLED,
          targetRoute: '/home',
          targetParams: { kind: 'invite_settled' },
          readAt: item.readAt ?? now,
        });
    return this.countUnread(userId);
  }

  async markRead(userId: string, id: string, now: Date) {
    const existing = this.items.get(id);
    if (!existing || existing.userId !== userId) {
      return { unreadCount: await this.countUnread(userId) };
    }
    const updated: StoredAppNotification = {
      ...existing,
      readAt: existing.readAt ?? now,
    };
    this.items.set(id, updated);
    return { notification: updated, unreadCount: await this.countUnread(userId) };
  }

  async markReadByEntity(userId: string, kind: AppNotificationKind, entityId: string, now: Date) {
    for (const [id, item] of this.items.entries()) {
      if (
        item.userId === userId &&
        item.kind === kind &&
        item.entityId === entityId &&
        !item.readAt
      ) {
        this.items.set(id, { ...item, readAt: now });
      }
    }
    return this.countUnread(userId);
  }

  async deleteById(userId: string, id: string) {
    const existing = this.items.get(id);
    if (!existing || existing.userId !== userId) {
      return { deleted: false, unreadCount: await this.countUnread(userId) };
    }
    this.items.delete(id);
    return { deleted: true, unreadCount: await this.countUnread(userId) };
  }

  async deleteRead(userId: string) {
    let deletedCount = 0;
    for (const [id, item] of this.items.entries()) {
      if (item.userId === userId && item.readAt) {
        this.items.delete(id);
        deletedCount += 1;
      }
    }
    return { deletedCount, unreadCount: await this.countUnread(userId) };
  }

  async markAllRead(userId: string, now: Date) {
    let updatedCount = 0;
    for (const [id, item] of this.items.entries()) {
      if (item.userId === userId && !item.readAt) {
        this.items.set(id, { ...item, readAt: now });
        updatedCount += 1;
      }
    }
    return { unreadCount: 0, updatedCount };
  }

  async setBodyByEntity(kinds: AppNotificationKind[], entityId: string, body: string) {
    for (const [id, item] of this.items.entries())
      if (kinds.includes(item.kind) && item.entityId === entityId)
        this.items.set(id, { ...item, body });
  }

  async deleteByEntity(kind: AppNotificationKind, entityId: string) {
    return this.deleteByEntities([kind], [entityId]);
  }

  async deleteByEntities(kinds: AppNotificationKind[], entityIds: string[]) {
    const affectedUsers = new Set<string>();
    const wanted = new Set(entityIds);
    for (const [id, item] of this.items.entries()) {
      if (kinds.includes(item.kind) && item.entityId && wanted.has(item.entityId)) {
        affectedUsers.add(item.userId);
        this.items.delete(id);
      }
    }
    return Promise.all(
      [...affectedUsers].map(async (userId) => ({
        userId,
        unreadCount: await this.countUnread(userId),
      })),
    );
  }
}

@Injectable()
export class MongoAppNotificationsRepository implements AppNotificationsRepository {
  constructor(
    @InjectModel(AppNotification.name, 'DATABASE_CONNECTION')
    private readonly model: Model<AppNotification>,
  ) {}

  async createIdempotent(input: CreateAppNotification) {
    const existing = await this.model
      .findOne({ userId: input.userId, dedupeKey: input.dedupeKey })
      .lean()
      .exec();
    if (existing) return { notification: toStored(existing), created: false };
    try {
      const created = await this.model.create(input);
      return { notification: toStored(created), created: true };
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        const concurrent = await this.model
          .findOne({ userId: input.userId, dedupeKey: input.dedupeKey })
          .lean()
          .exec();
        if (concurrent) return { notification: toStored(concurrent), created: false };
      }
      throw error;
    }
  }

  async listForUser(userId: string, limit: number, filter: AppNotificationFilter, before?: Date) {
    const query: Record<string, unknown> = { userId, ...this.filterQuery(filter, true) };
    if (before) query.createdAt = { $lt: before };

    const [values, unreadCount] = await Promise.all([
      this.model
        .find(query)
        .sort({ createdAt: -1, _id: -1 })
        .limit(limit + 1)
        .lean()
        .exec(),
      this.countUnread(userId),
    ]);
    const hasMore = values.length > limit;
    const notifications = values.slice(0, limit).map(toStored);
    const nextCursor = hasMore ? notifications.at(-1)?.createdAt.toISOString() : undefined;
    return { notifications, unreadCount, ...(nextCursor ? { nextCursor } : {}) };
  }

  async countUnread(userId: string) {
    return this.model.countDocuments({ userId, readAt: { $exists: false } }).exec();
  }

  private chatRange(userId: string, { coupleId, upTo, read }: ChatGroupRange) {
    return {
      userId,
      coupleId,
      kind: 'chat' as const,
      readAt: { $exists: read },
      createdAt: { $lte: upTo },
    };
  }

  async listOthers(userId: string, limit: number, filter: AppNotificationFilter, before?: Date) {
    const values = await this.model
      .find({
        userId,
        ...this.filterQuery(filter, false),
        ...(before ? { createdAt: { $lt: before } } : {}),
      })
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit)
      .lean()
      .exec();
    return values.map(toStored);
  }

  private filterQuery(filter: AppNotificationFilter, withChat: boolean): Record<string, unknown> {
    if (filter === 'drawing') return { kind: 'drawing' };
    if (filter === 'moods') return { kind: { $in: ['mood', 'interaction'] } };
    if (filter === 'partner') return { kind: 'pairing' };
    if (filter === 'notes')
      return { kind: { $in: ['love-note', ...(withChat ? ['chat'] : []), 'reaction'] } };
    return {
      ...(withChat ? {} : { kind: { $ne: 'chat' } }),
      ...(filter === 'unread' ? { readAt: { $exists: false } } : {}),
    };
  }

  async chatGroups(userId: string, filter: AppNotificationFilter) {
    if (!chatShown(filter)) return [];
    const groups = await this.model
      .aggregate<{ count: number; newest: Record<string, unknown> }>([
        {
          $match: {
            userId,
            kind: 'chat',
            ...(filter === 'unread' ? { readAt: { $exists: false } } : {}),
          },
        },
        { $sort: { createdAt: -1, _id: -1 } },
        {
          $group: {
            _id: { coupleId: '$coupleId', read: { $gt: ['$readAt', null] } },
            count: { $sum: 1 },
            newest: { $first: '$$ROOT' },
          },
        },
      ])
      .exec();
    return groups.map(({ count, newest }) => ({ count, newest: toStored(newest) }));
  }

  async markChatRead(userId: string, range: ChatGroupRange, now: Date) {
    await this.model
      .updateMany(this.chatRange(userId, { ...range, read: false }), { $set: { readAt: now } })
      .exec();
    return this.countUnread(userId);
  }

  async deleteChat(userId: string, range: ChatGroupRange) {
    await this.model.deleteMany(this.chatRange(userId, range)).exec();
    return this.countUnread(userId);
  }

  async unreadEntities(userId: string, coupleId: string, kinds: AppNotificationKind[]) {
    const values = await this.model
      .find({ userId, coupleId, kind: { $in: kinds }, readAt: { $exists: false } }, { entityId: 1 })
      .lean()
      .exec();
    return values.flatMap(({ entityId }) => (entityId ? [entityId] : []));
  }

  async markReadByEntities(
    userId: string,
    kinds: AppNotificationKind[],
    entityIds: string[],
    now: Date,
  ) {
    if (entityIds.length)
      await this.model
        .updateMany(
          {
            userId,
            kind: { $in: kinds },
            entityId: { $in: entityIds },
            readAt: { $exists: false },
          },
          { $set: { readAt: now } },
        )
        .exec();
    return this.countUnread(userId);
  }

  async settleInvite(userId: string, coupleId: string, now: Date) {
    const open = { userId, entityId: coupleId, 'targetParams.kind': 'invite_request' };
    await this.model
      .updateMany({ ...open, readAt: { $exists: false } }, { $set: { readAt: now } })
      .exec();
    await this.model
      .updateMany(open, {
        $set: {
          body: INVITE_SETTLED,
          targetRoute: '/home',
          targetParams: { kind: 'invite_settled' },
        },
      })
      .exec();
    return this.countUnread(userId);
  }

  async markRead(userId: string, id: string, now: Date) {
    if (!isValidObjectId(id)) {
      return { unreadCount: await this.countUnread(userId) };
    }
    const updated = await this.model
      .findOneAndUpdate({ _id: id, userId }, { $min: { readAt: now } }, { returnDocument: 'after' })
      .lean()
      .exec();
    const unreadCount = await this.countUnread(userId);
    return {
      ...(updated ? { notification: toStored(updated) } : {}),
      unreadCount,
    };
  }

  async markReadByEntity(userId: string, kind: AppNotificationKind, entityId: string, now: Date) {
    await this.model
      .updateMany({ userId, kind, entityId, readAt: { $exists: false } }, { $set: { readAt: now } })
      .exec();
    return this.countUnread(userId);
  }

  async deleteById(userId: string, id: string) {
    if (!isValidObjectId(id)) {
      return { deleted: false, unreadCount: await this.countUnread(userId) };
    }
    const result = await this.model.deleteOne({ _id: id, userId }).exec();
    return { deleted: (result.deletedCount ?? 0) > 0, unreadCount: await this.countUnread(userId) };
  }

  async deleteRead(userId: string) {
    const result = await this.model.deleteMany({ userId, readAt: { $exists: true } }).exec();
    return {
      deletedCount: result.deletedCount ?? 0,
      unreadCount: await this.countUnread(userId),
    };
  }

  async markAllRead(userId: string, now: Date) {
    const result = await this.model
      .updateMany({ userId, readAt: { $exists: false } }, { $set: { readAt: now } })
      .exec();
    return { unreadCount: 0, updatedCount: result.modifiedCount ?? 0 };
  }

  async setBodyByEntity(kinds: AppNotificationKind[], entityId: string, body: string) {
    await this.model.updateMany({ kind: { $in: kinds }, entityId }, { $set: { body } }).exec();
  }

  async deleteByEntity(kind: AppNotificationKind, entityId: string) {
    return this.deleteByEntities([kind], [entityId]);
  }

  async unreadOfKind(userId: string, kind: AppNotificationKind) {
    const values = await this.model
      .find({ userId, readAt: { $exists: false }, kind })
      .sort({ createdAt: -1 })
      .lean()
      .exec();
    return values.map(toStored);
  }

  async takeBack(kind: AppNotificationKind, entityId: string) {
    await this.model.deleteMany({ kind, entityId }).exec();
  }

  async deleteByEntities(kinds: AppNotificationKind[], entityIds: string[]) {
    const query = { kind: { $in: kinds }, entityId: { $in: entityIds } };
    const matches = await this.model.find(query, { userId: 1 }).lean().exec();
    const affectedUsers = new Set(matches.map((entry) => entry.userId));
    if (affectedUsers.size === 0) return [];
    await this.model.deleteMany(query).exec();
    return Promise.all(
      [...affectedUsers].map(async (userId) => ({
        userId,
        unreadCount: await this.countUnread(userId),
      })),
    );
  }
}
