import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { randomUUID } from 'node:crypto';

import { Message, MessageDocument, MessageKind } from './message.schema';

export const MESSAGES_REPOSITORY = Symbol('MESSAGES_REPOSITORY');
export type MessageReactionRecord = { userId: string; emoji: string };
export type StoredMessage = {
  id: string;
  coupleId: string;
  senderUserId: string;
  kind: MessageKind;
  content: string;
  clientMessageId: string;
  reactions: MessageReactionRecord[];
  createdAt: Date;
};
export type MessageCursor = { createdAt: Date; id: string };
export type CreateMessage = Omit<StoredMessage, 'id' | 'reactions' | 'createdAt'>;

export interface MessagesRepository {
  findByClientId(
    coupleId: string,
    senderUserId: string,
    clientMessageId: string,
  ): Promise<StoredMessage | undefined>;
  create(input: CreateMessage): Promise<StoredMessage>;
  list(
    coupleId: string,
    limit: number,
    before?: MessageCursor,
    kind?: MessageKind,
  ): Promise<StoredMessage[]>;
  findById(id: string): Promise<StoredMessage | undefined>;
  setReaction(id: string, userId: string, emoji?: string): Promise<StoredMessage | undefined>;
}

function toStored(value: MessageDocument | Record<string, unknown>): StoredMessage {
  const raw = value as MessageDocument & Record<string, unknown>;
  return {
    id: raw._id?.toString() ?? String(raw.id),
    coupleId: String(raw.coupleId),
    senderUserId: String(raw.senderUserId),
    kind: raw.kind as MessageKind,
    content: String(raw.content),
    clientMessageId: String(raw.clientMessageId),
    reactions: Array.isArray(raw.reactions)
      ? raw.reactions.map((entry) => ({
          userId: String((entry as unknown as Record<string, unknown>).userId),
          emoji: String((entry as unknown as Record<string, unknown>).emoji),
        }))
      : [],
    createdAt: raw.createdAt instanceof Date ? raw.createdAt : new Date(0),
  };
}

function compareDescending(a: StoredMessage, b: StoredMessage): number {
  return b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id);
}

@Injectable()
export class InMemoryMessagesRepository implements MessagesRepository {
  private readonly messages = new Map<string, StoredMessage>();
  async findByClientId(coupleId: string, senderUserId: string, clientMessageId: string) {
    return [...this.messages.values()].find(
      (m) =>
        m.coupleId === coupleId &&
        m.senderUserId === senderUserId &&
        m.clientMessageId === clientMessageId,
    );
  }
  async create(input: CreateMessage): Promise<StoredMessage> {
    const value = { ...input, id: randomUUID(), reactions: [], createdAt: new Date() };
    this.messages.set(value.id, value);
    return value;
  }
  async list(coupleId: string, limit: number, before?: MessageCursor, kind?: MessageKind) {
    return [...this.messages.values()]
      .filter(
        (m) =>
          m.coupleId === coupleId &&
          (!kind || m.kind === kind) &&
          (!before ||
            m.createdAt < before.createdAt ||
            (m.createdAt.getTime() === before.createdAt.getTime() && m.id < before.id)),
      )
      .sort(compareDescending)
      .slice(0, limit);
  }
  async findById(id: string) {
    return this.messages.get(id);
  }
  async setReaction(id: string, userId: string, emoji?: string) {
    const message = this.messages.get(id);
    if (!message) return undefined;
    const reactions = message.reactions.filter((reaction) => reaction.userId !== userId);
    if (emoji) reactions.push({ userId, emoji });
    const updated = { ...message, reactions };
    this.messages.set(id, updated);
    return updated;
  }
}

@Injectable()
export class MongoMessagesRepository implements MessagesRepository {
  constructor(
    @InjectModel(Message.name, 'DATABASE_CONNECTION') private readonly model: Model<Message>,
  ) {}
  async findByClientId(coupleId: string, senderUserId: string, clientMessageId: string) {
    const value = await this.model
      .findOne({ coupleId, senderUserId, clientMessageId })
      .lean()
      .exec();
    return value ? toStored(value) : undefined;
  }
  async create(input: CreateMessage) {
    return toStored(await this.model.create(input));
  }
  async list(coupleId: string, limit: number, before?: MessageCursor, kind?: MessageKind) {
    const query: Record<string, unknown> = { coupleId, ...(kind ? { kind } : {}) };
    if (before)
      query.$or = [
        { createdAt: { $lt: before.createdAt } },
        { createdAt: before.createdAt, _id: { $lt: before.id } },
      ];
    const values = await this.model
      .find(query)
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
  async setReaction(id: string, userId: string, emoji?: string) {
    await this.model.updateOne({ _id: id }, { $pull: { reactions: { userId } } }).exec();
    if (emoji)
      await this.model.updateOne({ _id: id }, { $push: { reactions: { userId, emoji } } }).exec();
    return this.findById(id);
  }
}
