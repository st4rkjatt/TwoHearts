import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema } from 'mongoose';

export type MessageDocument = HydratedDocument<Message>;
export type MessageKind = 'chat' | 'love-note';
export type MessageAttachment = {
  fileId: string;
  type: 'voice' | 'image' | 'file';
  name: string;
  mime: string;
  size: number;
  /** How long a voice note is. */
  seconds?: number;
};

const AttachmentSchema = new MongooseSchema<MessageAttachment>(
  {
    fileId: String,
    // Spelled out, or mongoose takes `type` for the type of the whole.
    type: { type: String },
    name: String,
    mime: String,
    size: Number,
    seconds: Number,
  },
  { _id: false },
);

@Schema({ collection: 'messages', timestamps: true })
export class Message {
  @Prop({ required: true, index: true }) coupleId!: string;
  @Prop({ required: true, index: true }) senderUserId!: string;
  @Prop({ required: true, enum: ['chat', 'love-note'] }) kind!: MessageKind;
  @Prop({ required: true, maxlength: 2000 }) content!: string;
  /** The words, closed on the writer's phone: only the two phones can open them. */
  @Prop({ type: String, maxlength: 20_000 }) sealed?: string;
  @Prop({ required: true, maxlength: 64 }) clientMessageId!: string;
  @Prop({
    type: [{ userId: { type: String, required: true }, emoji: { type: String, required: true } }],
    default: [],
  })
  reactions!: Array<{ userId: string; emoji: string }>;
  /** With it the content only says what it is, for the inbox and for older apps. */
  @Prop({ type: AttachmentSchema })
  attachment?: MessageAttachment;
  /** Who took it off their own side only. */
  @Prop({ type: [String], default: [] }) hiddenFor!: string[];
  @Prop({ type: Date }) editedAt?: Date;
  /** Gone for both: only this mark is left, the words are erased. */
  @Prop({ type: Date }) deletedAt?: Date;
}

/** Up to when someone has seen the chat: one small mark for each, not one on every message. */
@Schema({ collection: 'message_seen' })
export class MessageSeen {
  @Prop({ required: true }) coupleId!: string;
  @Prop({ required: true }) userId!: string;
  @Prop({ type: Date, required: true }) upTo!: Date;
}
export const MessageSeenSchema = SchemaFactory.createForClass(MessageSeen);
MessageSeenSchema.index({ coupleId: 1, userId: 1 }, { unique: true });

export const MessageSchema = SchemaFactory.createForClass(Message);
MessageSchema.index({ coupleId: 1, createdAt: -1, _id: -1 });
MessageSchema.index({ coupleId: 1, updatedAt: -1 });
MessageSchema.index({ coupleId: 1, senderUserId: 1, clientMessageId: 1 }, { unique: true });
