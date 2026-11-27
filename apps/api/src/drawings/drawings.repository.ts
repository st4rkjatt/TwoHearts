import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { randomUUID } from 'node:crypto';

import { Drawing, DrawingDocument, DrawingStatus } from './drawing.schema';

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
};
export type CreateDrawing = Omit<
  StoredDrawing,
  'id' | 'deliveryStatus' | 'createdAt' | 'deliveredAt'
>;
export interface DrawingsRepository {
  findByClientId(
    coupleId: string,
    senderUserId: string,
    clientDrawingId: string,
  ): Promise<StoredDrawing | undefined>;
  create(input: CreateDrawing): Promise<StoredDrawing>;
  list(coupleId: string, limit: number): Promise<StoredDrawing[]>;
  findById(id: string): Promise<StoredDrawing | undefined>;
  markDelivered(id: string, now: Date): Promise<StoredDrawing | undefined>;
  markOpened(id: string, now: Date): Promise<StoredDrawing | undefined>;
  markDismissed(id: string, now: Date): Promise<StoredDrawing | undefined>;
}

function toStored(value: DrawingDocument | Record<string, unknown>): StoredDrawing {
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
    ...(raw.deliveredAt instanceof Date ? { deliveredAt: raw.deliveredAt } : {}),
    ...(raw.openedAt instanceof Date ? { openedAt: raw.openedAt } : {}),
    ...(raw.dismissedAt instanceof Date ? { dismissedAt: raw.dismissedAt } : {}),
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
    };
    this.drawings.set(drawing.id, drawing);
    return drawing;
  }
  async list(coupleId: string, limit: number) {
    return [...this.drawings.values()]
      .filter((drawing) => drawing.coupleId === coupleId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit);
  }
  async findById(id: string) {
    return this.drawings.get(id);
  }
  async markDelivered(id: string, now: Date) {
    const drawing = this.drawings.get(id);
    if (!drawing) return undefined;
    const updated = { ...drawing, deliveryStatus: 'delivered' as const, deliveredAt: now };
    this.drawings.set(id, updated);
    return updated;
  }
  async markOpened(id: string, now: Date) {
    const drawing = this.drawings.get(id);
    if (!drawing) return undefined;
    const updated = {
      ...drawing,
      deliveryStatus: 'delivered' as const,
      deliveredAt: drawing.deliveredAt ?? now,
      openedAt: drawing.openedAt ?? now,
    };
    this.drawings.set(id, updated);
    return updated;
  }
  async markDismissed(id: string, now: Date) {
    const drawing = this.drawings.get(id);
    if (!drawing) return undefined;
    const updated = { ...drawing, dismissedAt: drawing.dismissedAt ?? now };
    this.drawings.set(id, updated);
    return updated;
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
  async findById(id: string) {
    const value = await this.model.findById(id).lean().exec();
    return value ? toStored(value) : undefined;
  }
  async markDelivered(id: string, now: Date) {
    const value = await this.model
      .findOneAndUpdate(
        { _id: id },
        { $set: { deliveryStatus: 'delivered' }, $min: { deliveredAt: now } },
        { new: true },
      )
      .lean()
      .exec();
    return value ? toStored(value) : undefined;
  }
  async markOpened(id: string, now: Date) {
    const value = await this.model
      .findOneAndUpdate(
        { _id: id },
        { $set: { deliveryStatus: 'delivered' }, $min: { deliveredAt: now, openedAt: now } },
        { new: true },
      )
      .lean()
      .exec();
    return value ? toStored(value) : undefined;
  }
  async markDismissed(id: string, now: Date) {
    const value = await this.model
      .findOneAndUpdate({ _id: id }, { $min: { dismissedAt: now } }, { new: true })
      .lean()
      .exec();
    return value ? toStored(value) : undefined;
  }
}
