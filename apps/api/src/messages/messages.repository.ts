import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { randomUUID } from 'node:crypto';

import {
  Message,
  MessageDocument,
  MessageKind,
  MessageAttachment,
  MessageSeen,
} from './message.schema';

export const MESSAGES_REPOSITORY = Symbol('MESSAGES_REPOSITORY');
export type MessageReactionRecord = { userId: string; emoji: string };
export type StoredMessage = {
  id: string;
  coupleId: string;
  senderUserId: string;
  kind: MessageKind;
  content: string;
  sealed?: string;
  clientMessageId: string;
  reactions: MessageReactionRecord[];
  createdAt: Date;
  editedAt?: Date;
  deletedAt?: Date;
  attachment?: MessageAttachment;
};
export type MessageCursor = { createdAt: Date; id: string };
export type CreateMessage = Omit<
  StoredMessage,
  'id' | 'reactions' | 'createdAt' | 'editedAt' | 'deletedAt'
>;
/** What changed in messages that may already be on a phone; `all` when that is too much to list. */
export type MessageChanges = { messages: StoredMessage[]; removed: string[]; all: boolean };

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
    viewerId?: string,
  ): Promise<StoredMessage[]>;
  findById(id: string): Promise<StoredMessage | undefined>;
  setReaction(id: string, userId: string, emoji?: string): Promise<StoredMessage | undefined>;
  /** Who took it off their own side. Never sent to anyone: the partner is not told. */
  hiddenFor(id: string): Promise<string[]>;
  edit(id: string, content: string, sealed?: string): Promise<StoredMessage | undefined>;
  hide(id: string, userId: string): Promise<void>;
  /** Erases it for both. */
  erase(id: string): Promise<void>;
  hideUpTo(coupleId: string, upTo: Date, userId: string): Promise<void>;
  /** Erases them for both; answers which, and the files that go with them. */
  eraseUpTo(coupleId: string, upTo: Date): Promise<Array<{ id: string; fileId?: string }>>;
  /** Newest first. */
  search(
    coupleId: string,
    words: string,
    viewerId: string,
    limit: number,
  ): Promise<StoredMessage[]>;
  changedSince(
    coupleId: string,
    since: Date,
    viewerId: string,
    limit: number,
  ): Promise<MessageChanges>;
  /** Answers whether they had not seen that far yet. It never goes back. */
  markSeen(coupleId: string, userId: string, upTo: Date): Promise<boolean>;
  seenUpTo(coupleId: string, userId: string): Promise<Date | undefined>;
  /** Those of the ids that belong to the couple's chat (not their notes) and are that old. */
  writtenBy(coupleId: string, ids: string[], upTo: Date): Promise<string[]>;
}

function toStored(value: MessageDocument | Record<string, unknown>): StoredMessage {
  const raw = value as MessageDocument & Record<string, unknown>;
  return {
    id: raw._id?.toString() ?? String(raw.id),
    coupleId: String(raw.coupleId),
    senderUserId: String(raw.senderUserId),
    kind: raw.kind as MessageKind,
    content: String(raw.content),
    ...(raw.sealed ? { sealed: String(raw.sealed) } : {}),
    clientMessageId: String(raw.clientMessageId),
    reactions: Array.isArray(raw.reactions)
      ? raw.reactions.map((entry) => ({
          userId: String((entry as unknown as Record<string, unknown>).userId),
          emoji: String((entry as unknown as Record<string, unknown>).emoji),
        }))
      : [],
    createdAt: raw.createdAt instanceof Date ? raw.createdAt : new Date(0),
    ...(raw.editedAt instanceof Date ? { editedAt: raw.editedAt } : {}),
    ...(raw.deletedAt instanceof Date ? { deletedAt: raw.deletedAt } : {}),
    ...(raw.attachment?.fileId ? { attachment: attachmentOf(raw.attachment) } : {}),
  };
}

/** The words as they are written, not as a pattern. */
const matcher = (words: string) => new RegExp(words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

const attachmentOf = ({ fileId, type, name, mime, size, seconds }: MessageAttachment) => ({
  fileId,
  type,
  name,
  mime,
  size,
  ...(typeof seconds === 'number' ? { seconds } : {}),
});

function changesOf(
  entries: Array<{ message: StoredMessage; hidden: boolean }>,
  limit: number,
): MessageChanges {
  if (entries.length > limit) return { messages: [], removed: [], all: true };
  const gone = ({ message, hidden }: { message: StoredMessage; hidden: boolean }) =>
    hidden || message.deletedAt !== undefined;
  return {
    messages: entries.filter((entry) => !gone(entry)).map(({ message }) => message),
    removed: entries.filter(gone).map(({ message }) => message.id),
    all: false,
  };
}

function compareDescending(a: StoredMessage, b: StoredMessage): number {
  return b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id);
}

@Injectable()
export class InMemoryMessagesRepository implements MessagesRepository {
  private readonly messages = new Map<string, StoredMessage>();
  private readonly hidden = new Map<string, Set<string>>();
  private readonly updatedAt = new Map<string, Date>();
  private put(value: StoredMessage): StoredMessage {
    this.messages.set(value.id, value);
    this.updatedAt.set(value.id, new Date());
    return value;
  }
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
    return this.put(value);
  }
  async list(
    coupleId: string,
    limit: number,
    before?: MessageCursor,
    kind?: MessageKind,
    viewerId?: string,
  ) {
    return [...this.messages.values()]
      .filter(
        (m) =>
          m.coupleId === coupleId &&
          !m.deletedAt &&
          !(viewerId && this.hidden.get(m.id)?.has(viewerId)) &&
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
    return this.put({ ...message, reactions });
  }
  async hiddenFor(id: string) {
    return [...(this.hidden.get(id) ?? [])];
  }
  async edit(id: string, content: string, sealed?: string) {
    const message = this.messages.get(id);
    if (!message || message.deletedAt) return undefined;
    return this.put({ ...message, content, sealed, editedAt: new Date() });
  }
  async hide(id: string, userId: string) {
    const message = this.messages.get(id);
    if (!message) return;
    this.hidden.set(id, new Set([...(this.hidden.get(id) ?? []), userId]));
    this.put(message);
  }
  async erase(id: string) {
    const message = this.messages.get(id);
    if (!message) return;
    const erased = { ...message, content: '', reactions: [], deletedAt: new Date() };
    delete erased.attachment;
    delete erased.sealed;
    this.put(erased);
  }
  private upTo(coupleId: string, upTo: Date) {
    return [...this.messages.values()].filter(
      (m) => m.coupleId === coupleId && !m.deletedAt && m.createdAt <= upTo,
    );
  }
  async hideUpTo(coupleId: string, upTo: Date, userId: string) {
    for (const { id } of this.upTo(coupleId, upTo)) await this.hide(id, userId);
  }
  async eraseUpTo(coupleId: string, upTo: Date) {
    const gone = this.upTo(coupleId, upTo).map(({ id, attachment }) => ({
      id,
      fileId: attachment?.fileId,
    }));
    for (const { id } of gone) await this.erase(id);
    return gone;
  }
  async search(coupleId: string, words: string, viewerId: string, limit: number) {
    const all = await this.list(coupleId, Infinity, undefined, undefined, viewerId);
    return all.filter((m) => !m.sealed && matcher(words).test(m.content)).slice(0, limit);
  }
  async changedSince(coupleId: string, since: Date, viewerId: string, limit: number) {
    const entries = [...this.messages.values()]
      .filter((m) => m.coupleId === coupleId && this.updatedAt.get(m.id)! >= since)
      .map((message) => ({
        message,
        hidden: this.hidden.get(message.id)?.has(viewerId) ?? false,
      }));
    return changesOf(entries, limit);
  }
  private readonly seen = new Map<string, Date>();
  async markSeen(coupleId: string, userId: string, upTo: Date) {
    const key = `${coupleId}:${userId}`;
    const before = this.seen.get(key);
    if (before && before >= upTo) return false;
    this.seen.set(key, upTo);
    return true;
  }
  async seenUpTo(coupleId: string, userId: string) {
    return this.seen.get(`${coupleId}:${userId}`);
  }
  async writtenBy(coupleId: string, ids: string[], upTo: Date) {
    return ids.filter((id) => {
      const message = this.messages.get(id);
      return message?.coupleId === coupleId && message.kind === 'chat' && message.createdAt <= upTo;
    });
  }
}

const ERASED = () => ({
  $set: { content: '', reactions: [], deletedAt: new Date() },
  $unset: { attachment: 1, sealed: 1 },
});

@Injectable()
export class MongoMessagesRepository implements MessagesRepository {
  constructor(
    @InjectModel(Message.name, 'DATABASE_CONNECTION') private readonly model: Model<Message>,
    @InjectModel(MessageSeen.name, 'DATABASE_CONNECTION')
    private readonly seenModel: Model<MessageSeen>,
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
  async list(
    coupleId: string,
    limit: number,
    before?: MessageCursor,
    kind?: MessageKind,
    viewerId?: string,
  ) {
    const query: Record<string, unknown> = {
      coupleId,
      deletedAt: null,
      ...(kind ? { kind } : {}),
      ...(viewerId ? { hiddenFor: { $ne: viewerId } } : {}),
    };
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
    if (!isValidObjectId(id)) return undefined;
    const value = await this.model.findById(id).lean().exec();
    return value ? toStored(value) : undefined;
  }
  async setReaction(id: string, userId: string, emoji?: string) {
    await this.model.updateOne({ _id: id }, { $pull: { reactions: { userId } } }).exec();
    if (emoji)
      await this.model.updateOne({ _id: id }, { $push: { reactions: { userId, emoji } } }).exec();
    return this.findById(id);
  }
  async hiddenFor(id: string) {
    const value = await this.model.findById(id, { hiddenFor: 1 }).lean().exec();
    return (value?.hiddenFor ?? []).map(String);
  }
  async edit(id: string, content: string, sealed?: string) {
    const value = await this.model
      .findOneAndUpdate(
        { _id: id, deletedAt: null },
        { $set: { content, editedAt: new Date(), ...(sealed ? { sealed } : {}) } },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    return value ? toStored(value) : undefined;
  }
  async hide(id: string, userId: string) {
    await this.model.updateOne({ _id: id }, { $addToSet: { hiddenFor: userId } }).exec();
  }
  async erase(id: string) {
    await this.model.updateOne({ _id: id }, ERASED()).exec();
  }
  async hideUpTo(coupleId: string, upTo: Date, userId: string) {
    await this.model
      .updateMany(
        { coupleId, createdAt: { $lte: upTo }, deletedAt: null, hiddenFor: { $ne: userId } },
        { $addToSet: { hiddenFor: userId } },
      )
      .exec();
  }
  async eraseUpTo(coupleId: string, upTo: Date) {
    const values = await this.model
      .find({ coupleId, createdAt: { $lte: upTo }, deletedAt: null }, { 'attachment.fileId': 1 })
      .lean()
      .exec();
    const ids = values.map(({ _id }) => _id);
    if (ids.length > 0) await this.model.updateMany({ _id: { $in: ids } }, ERASED()).exec();
    return values.map(({ _id, attachment }) => ({ id: String(_id), fileId: attachment?.fileId }));
  }
  async search(coupleId: string, words: string, viewerId: string, limit: number) {
    const values = await this.model
      .find({
        coupleId,
        deletedAt: null,
        hiddenFor: { $ne: viewerId },
        // Sealed ones are searched on the phone.
        sealed: null,
        content: matcher(words),
      })
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit)
      .maxTimeMS(5_000)
      .lean()
      .exec();
    return values.map(toStored);
  }
  async changedSince(coupleId: string, since: Date, viewerId: string, limit: number) {
    const values = await this.model
      .find({ coupleId, updatedAt: { $gte: since } })
      .sort({ updatedAt: -1 })
      .limit(limit + 1)
      .lean()
      .exec();
    return changesOf(
      values.map((value) => ({
        message: toStored(value),
        hidden: (value.hiddenFor ?? []).includes(viewerId),
      })),
      limit,
    );
  }
  async markSeen(coupleId: string, userId: string, upTo: Date) {
    const mark = () =>
      this.seenModel.updateOne({ coupleId, userId }, { $max: { upTo } }, { upsert: true }).exec();
    // Two phones of one person may make the first mark at the same moment.
    const done = await mark().catch((error: { code?: number }) => {
      if (error.code === 11000) return mark();
      throw error;
    });
    return done.modifiedCount + done.upsertedCount > 0;
  }
  async seenUpTo(coupleId: string, userId: string) {
    const value = await this.seenModel.findOne({ coupleId, userId }).lean().exec();
    return value?.upTo;
  }
  async writtenBy(coupleId: string, ids: string[], upTo: Date) {
    const values = await this.model
      .find(
        {
          _id: { $in: ids.filter((id) => isValidObjectId(id)) },
          coupleId,
          kind: 'chat',
          createdAt: { $lte: upTo },
        },
        { _id: 1 },
      )
      .lean()
      .exec();
    return values.map(({ _id }) => String(_id));
  }
}
