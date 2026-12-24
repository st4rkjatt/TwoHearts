import { Injectable } from '@nestjs/common';
import { InjectModel, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Model } from 'mongoose';

export const CHAT_KEYS = Symbol('CHAT_KEYS');

/** What a sealed message says to an app that cannot open it. The words never reach the server. */
export const SEALED_TEXT = '🔒 Update the app to read this message';

/** 32 bytes as base64. */
const KEY = '[A-Za-z0-9+/]{43}=';
export const PUBLIC_KEY = new RegExp(`^${KEY}$`);
/** Version, the writer's key, the reader's key, a nonce and the sealed words. */
export const SEALED = new RegExp(
  `^1\\.${KEY}\\.${KEY}\\.[A-Za-z0-9+/]{32}\\.[A-Za-z0-9+/]+={0,2}$`,
);
export const MAX_SEALED = 20_000;

export const keysOf = (sealed: string) => {
  const [, from = '', to = ''] = sealed.split('.');
  return { from, to };
};

/**
 * The public half of the key each person's phone made for the chat. The secret half never leaves
 * the phone, so nobody here can open a message.
 */
@Schema({ collection: 'chat_keys', timestamps: true })
export class ChatKey {
  @Prop({ required: true, unique: true }) userId!: string;
  @Prop({ required: true, maxlength: 44 }) publicKey!: string;
}
export const ChatKeySchema = SchemaFactory.createForClass(ChatKey);

export interface ChatKeys {
  get(userId: string): Promise<string | undefined>;
  /** Answers whether it is another one than before. */
  set(userId: string, publicKey: string): Promise<boolean>;
}

@Injectable()
export class InMemoryChatKeys implements ChatKeys {
  private readonly keys = new Map<string, string>();
  async get(userId: string) {
    return this.keys.get(userId);
  }
  async set(userId: string, publicKey: string) {
    const isNew = this.keys.get(userId) !== publicKey;
    this.keys.set(userId, publicKey);
    return isNew;
  }
}

@Injectable()
export class MongoChatKeys implements ChatKeys {
  constructor(
    @InjectModel(ChatKey.name, 'DATABASE_CONNECTION') private readonly model: Model<ChatKey>,
  ) {}
  async get(userId: string) {
    return (await this.model.findOne({ userId }).lean().exec())?.publicKey;
  }
  async set(userId: string, publicKey: string) {
    const put = () =>
      this.model
        .findOneAndUpdate({ userId }, { $set: { publicKey } }, { upsert: true })
        .lean()
        .exec();
    // Two phones of a new account at the same moment.
    const before = await put().catch((error: { code?: number }) => {
      if (error.code === 11000) return put();
      throw error;
    });
    return before?.publicKey !== publicKey;
  }
}
