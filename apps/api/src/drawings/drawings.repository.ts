import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { randomUUID } from 'node:crypto';

import {
  Drawing,
  DrawingDeliveryChannel,
  DrawingDocument,
  DrawingOpenSource,
  DrawingOverlayOutcome,
  DrawingStatus,
} from './drawing.schema';

export const DRAWINGS_REPOSITORY = Symbol('DRAWINGS_REPOSITORY');
export type StoredDrawing = {
  id: string;
  coupleId: string;
  senderUserId: string;
  title: string;
  backgroundColor: string;
  strokes: Array<Record<string, unknown>>;
  clientDrawingId: string;
  deliveryStatus: DrawingStatus;
  createdAt: Date;
  deliveredAt?: Date;
  openedAt?: Date;
  dismissedAt?: Date;
  deliveryChannel?: DrawingDeliveryChannel;
  overlayOutcome?: DrawingOverlayOutcome;
  openSource?: DrawingOpenSource;
  openCount: number;
  appOnly?: boolean;
  reaction?: string;
  reactedAt?: Date;
};
export type CreateDrawing = Omit<
  StoredDrawing,
  | 'id'
  | 'deliveryStatus'
  | 'createdAt'
  | 'deliveredAt'
  | 'openedAt'
  | 'dismissedAt'
  | 'deliveryChannel'
  | 'overlayOutcome'
  | 'openSource'
  | 'openCount'
  | 'reaction'
  | 'reactedAt'
>;
export type DeliveryUpdateMeta = {
  channel?: DrawingDeliveryChannel;
  overlayOutcome?: DrawingOverlayOutcome;
};
export type OpenedUpdateMeta = {
  source?: DrawingOpenSource;
};
export type DismissedUpdateMeta = {
  overlayOutcome?: DrawingOverlayOutcome;
};
export type DrawingAnalyticsSummary = {
  total: number;
  pendingCount: number;
  deliveredCount: number;
  openedCount: number;
  dismissedCount: number;
  byChannel: Record<DrawingDeliveryChannel, number>;
  byOverlayOutcome: Record<DrawingOverlayOutcome, number>;
};
export interface DrawingsRepository {
  findByClientId(
    coupleId: string,
    senderUserId: string,
    clientDrawingId: string,
  ): Promise<StoredDrawing | undefined>;
  create(input: CreateDrawing): Promise<StoredDrawing>;
  list(coupleId: string, limit: number): Promise<StoredDrawing[]>;
  /** The newest from this sender that may be seen on a lock screen. */
  latestForLockScreen(coupleId: string, senderUserId: string): Promise<StoredDrawing | undefined>;
  findById(id: string): Promise<StoredDrawing | undefined>;
  markDelivered(
    id: string,
    now: Date,
    meta?: DeliveryUpdateMeta,
  ): Promise<StoredDrawing | undefined>;
  markOpened(id: string, now: Date, meta?: OpenedUpdateMeta): Promise<StoredDrawing | undefined>;
  markDismissed(
    id: string,
    now: Date,
    meta?: DismissedUpdateMeta,
  ): Promise<StoredDrawing | undefined>;
  setReaction(id: string, emoji: string | undefined, now: Date): Promise<StoredDrawing | undefined>;
  deleteById(id: string): Promise<boolean>;
  getAnalytics(coupleId: string): Promise<DrawingAnalyticsSummary>;
}

function emptyAnalytics(): DrawingAnalyticsSummary {
  return {
    total: 0,
    pendingCount: 0,
    deliveredCount: 0,
    openedCount: 0,
    dismissedCount: 0,
    byChannel: { socket: 0, fcm: 0, history_sync: 0 },
    byOverlayOutcome: {
      shown: 0,
      hidden_keyguard: 0,
      blocked_permission: 0,
      blocked_os: 0,
      not_attempted: 0,
    },
  };
}

function toStored(value: Drawing | Record<string, unknown>): StoredDrawing {
  const raw = value as DrawingDocument & Record<string, unknown>;
  return {
    id: raw._id?.toString() ?? String(raw.id),
    coupleId: String(raw.coupleId),
    senderUserId: String(raw.senderUserId),
    title: String(raw.title),
    backgroundColor: String(raw.backgroundColor),
    strokes: Array.isArray(raw.strokes) ? (raw.strokes as Array<Record<string, unknown>>) : [],
    clientDrawingId: String(raw.clientDrawingId),
    deliveryStatus: raw.deliveryStatus as DrawingStatus,
    createdAt: raw.createdAt instanceof Date ? raw.createdAt : new Date(0),
    openCount: typeof raw.openCount === 'number' ? raw.openCount : 0,
    ...(raw.deliveredAt instanceof Date ? { deliveredAt: raw.deliveredAt } : {}),
    ...(raw.openedAt instanceof Date ? { openedAt: raw.openedAt } : {}),
    ...(raw.dismissedAt instanceof Date ? { dismissedAt: raw.dismissedAt } : {}),
    ...(typeof raw.deliveryChannel === 'string'
      ? { deliveryChannel: raw.deliveryChannel as DrawingDeliveryChannel }
      : {}),
    ...(typeof raw.overlayOutcome === 'string'
      ? { overlayOutcome: raw.overlayOutcome as DrawingOverlayOutcome }
      : {}),
    ...(typeof raw.openSource === 'string'
      ? { openSource: raw.openSource as DrawingOpenSource }
      : {}),
    ...(raw.appOnly === true ? { appOnly: true } : {}),
    ...(typeof raw.reaction === 'string' ? { reaction: raw.reaction } : {}),
    ...(raw.reactedAt instanceof Date ? { reactedAt: raw.reactedAt } : {}),
  };
}

@Injectable()
export class InMemoryDrawingsRepository implements DrawingsRepository {
  private readonly drawings = new Map<string, StoredDrawing>();
  async findByClientId(coupleId: string, senderUserId: string, clientDrawingId: string) {
    return [...this.drawings.values()].find(
      (drawing) =>
        drawing.coupleId === coupleId &&
        drawing.senderUserId === senderUserId &&
        drawing.clientDrawingId === clientDrawingId,
    );
  }
  async create(input: CreateDrawing): Promise<StoredDrawing> {
    const drawing: StoredDrawing = {
      ...input,
      id: randomUUID(),
      deliveryStatus: 'pending',
      createdAt: new Date(),
      openCount: 0,
    };
    this.drawings.set(drawing.id, drawing);
    return drawing;
  }
  async list(coupleId: string, limit: number) {
    return this.newest(coupleId).slice(0, limit);
  }
  async latestForLockScreen(coupleId: string, senderUserId: string) {
    return this.newest(coupleId).find(
      (drawing) => drawing.senderUserId === senderUserId && !drawing.appOnly,
    );
  }
  private newest(coupleId: string) {
    return [...this.drawings.values()]
      .filter((drawing) => drawing.coupleId === coupleId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }
  async findById(id: string) {
    return this.drawings.get(id);
  }
  async markDelivered(id: string, now: Date, meta?: DeliveryUpdateMeta) {
    const drawing = this.drawings.get(id);
    if (!drawing) return undefined;
    const deliveredAt =
      drawing.deliveredAt && drawing.deliveredAt.getTime() < now.getTime()
        ? drawing.deliveredAt
        : now;
    const updated: StoredDrawing = {
      ...drawing,
      deliveryStatus: 'delivered',
      deliveredAt,
      ...(meta?.channel ? { deliveryChannel: meta.channel } : {}),
      ...(meta?.overlayOutcome ? { overlayOutcome: meta.overlayOutcome } : {}),
    };
    this.drawings.set(id, updated);
    return updated;
  }
  async markOpened(id: string, now: Date, meta?: OpenedUpdateMeta) {
    const drawing = this.drawings.get(id);
    if (!drawing) return undefined;
    const updated: StoredDrawing = {
      ...drawing,
      deliveryStatus: 'delivered',
      deliveredAt: drawing.deliveredAt ?? now,
      openedAt: drawing.openedAt ?? now,
      openCount: (drawing.openCount ?? 0) + 1,
      ...(meta?.source ? { openSource: meta.source } : {}),
    };
    this.drawings.set(id, updated);
    return updated;
  }
  async markDismissed(id: string, now: Date, meta?: DismissedUpdateMeta) {
    const drawing = this.drawings.get(id);
    if (!drawing) return undefined;
    const updated: StoredDrawing = {
      ...drawing,
      deliveryStatus: 'delivered',
      deliveredAt: drawing.deliveredAt ?? now,
      dismissedAt: drawing.dismissedAt ?? now,
      ...(meta?.overlayOutcome ? { overlayOutcome: meta.overlayOutcome } : {}),
    };
    this.drawings.set(id, updated);
    return updated;
  }
  async setReaction(id: string, emoji: string | undefined, now: Date) {
    const drawing = this.drawings.get(id);
    if (!drawing) return undefined;
    const updated: StoredDrawing = {
      ...drawing,
      reaction: emoji,
      reactedAt: emoji ? now : undefined,
    };
    this.drawings.set(id, updated);
    return updated;
  }
  async deleteById(id: string) {
    return this.drawings.delete(id);
  }
  async getAnalytics(coupleId: string): Promise<DrawingAnalyticsSummary> {
    const summary = emptyAnalytics();
    for (const drawing of this.drawings.values()) {
      if (drawing.coupleId !== coupleId) continue;
      summary.total += 1;
      if (drawing.deliveryStatus === 'pending') summary.pendingCount += 1;
      else summary.deliveredCount += 1;
      if (drawing.openedAt) summary.openedCount += 1;
      if (drawing.dismissedAt) summary.dismissedCount += 1;
      if (drawing.deliveryChannel) summary.byChannel[drawing.deliveryChannel] += 1;
      if (drawing.overlayOutcome) summary.byOverlayOutcome[drawing.overlayOutcome] += 1;
    }
    return summary;
  }
}

@Injectable()
export class MongoDrawingsRepository implements DrawingsRepository {
  constructor(
    @InjectModel(Drawing.name, 'DATABASE_CONNECTION') private readonly model: Model<Drawing>,
  ) {}
  async findByClientId(coupleId: string, senderUserId: string, clientDrawingId: string) {
    const value = await this.model
      .findOne({ coupleId, senderUserId, clientDrawingId })
      .lean()
      .exec();
    return value ? toStored(value) : undefined;
  }
  async create(input: CreateDrawing) {
    return toStored(await this.model.create(input));
  }
  async list(coupleId: string, limit: number) {
    const values = await this.model
      .find({ coupleId })
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit)
      .lean()
      .exec();
    return values.map(toStored);
  }
  async latestForLockScreen(coupleId: string, senderUserId: string) {
    const value = await this.model
      .findOne({ coupleId, senderUserId, appOnly: { $ne: true } })
      .sort({ createdAt: -1, _id: -1 })
      .lean()
      .exec();
    return value ? toStored(value) : undefined;
  }
  async findById(id: string) {
    if (!isValidObjectId(id)) return undefined;
    const value = await this.model.findById(id).lean().exec();
    return value ? toStored(value) : undefined;
  }
  async markDelivered(id: string, now: Date, meta?: DeliveryUpdateMeta) {
    if (!isValidObjectId(id)) return undefined;
    const setFields: Record<string, unknown> = { deliveryStatus: 'delivered' };
    if (meta?.channel) setFields.deliveryChannel = meta.channel;
    if (meta?.overlayOutcome) setFields.overlayOutcome = meta.overlayOutcome;
    const value = await this.model
      .findOneAndUpdate(
        { _id: id },
        { $set: setFields, $min: { deliveredAt: now } },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    return value ? toStored(value) : undefined;
  }
  async markOpened(id: string, now: Date, meta?: OpenedUpdateMeta) {
    if (!isValidObjectId(id)) return undefined;
    const setFields: Record<string, unknown> = { deliveryStatus: 'delivered' };
    if (meta?.source) setFields.openSource = meta.source;
    const value = await this.model
      .findOneAndUpdate(
        { _id: id },
        {
          $set: setFields,
          $min: { deliveredAt: now, openedAt: now },
          $inc: { openCount: 1 },
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    return value ? toStored(value) : undefined;
  }
  async markDismissed(id: string, now: Date, meta?: DismissedUpdateMeta) {
    if (!isValidObjectId(id)) return undefined;
    const setFields: Record<string, unknown> = { deliveryStatus: 'delivered' };
    if (meta?.overlayOutcome) setFields.overlayOutcome = meta.overlayOutcome;
    const value = await this.model
      .findOneAndUpdate(
        { _id: id },
        { $set: setFields, $min: { deliveredAt: now, dismissedAt: now } },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    return value ? toStored(value) : undefined;
  }
  async setReaction(id: string, emoji: string | undefined, now: Date) {
    if (!isValidObjectId(id)) return undefined;
    const value = await this.model
      .findOneAndUpdate(
        { _id: id },
        emoji
          ? { $set: { reaction: emoji, reactedAt: now } }
          : { $unset: { reaction: 1, reactedAt: 1 } },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    return value ? toStored(value) : undefined;
  }
  async deleteById(id: string) {
    if (!isValidObjectId(id)) return false;
    const result = await this.model.deleteOne({ _id: id }).exec();
    return (result.deletedCount ?? 0) > 0;
  }
  async getAnalytics(coupleId: string): Promise<DrawingAnalyticsSummary> {
    const records = await this.model
      .find(
        { coupleId },
        {
          deliveryStatus: 1,
          openedAt: 1,
          dismissedAt: 1,
          deliveryChannel: 1,
          overlayOutcome: 1,
        },
      )
      .lean()
      .exec();
    const summary = emptyAnalytics();
    for (const record of records) {
      summary.total += 1;
      if (record.deliveryStatus === 'pending') summary.pendingCount += 1;
      else summary.deliveredCount += 1;
      if (record.openedAt) summary.openedCount += 1;
      if (record.dismissedAt) summary.dismissedCount += 1;
      if (
        typeof record.deliveryChannel === 'string' &&
        record.deliveryChannel in summary.byChannel
      ) {
        summary.byChannel[record.deliveryChannel as DrawingDeliveryChannel] += 1;
      }
      if (
        typeof record.overlayOutcome === 'string' &&
        record.overlayOutcome in summary.byOverlayOutcome
      ) {
        summary.byOverlayOutcome[record.overlayOutcome as DrawingOverlayOutcome] += 1;
      }
    }
    return summary;
  }
}
