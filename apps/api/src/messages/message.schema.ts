import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type MessageDocument = HydratedDocument<Message>;
export type MessageKind = 'chat' | 'love-note';

@Schema({ collection: 'messages', timestamps: true })
export class Message {
  @Prop({ required: true, index: true }) coupleId!: string;
  @Prop({ required: true, index: true }) senderUserId!: string;
  @Prop({ required: true, enum: ['chat', 'love-note'] }) kind!: MessageKind;
  @Prop({ required: true, maxlength: 2000 }) content!: string;
  @Prop({ required: true, maxlength: 64 }) clientMessageId!: string;
  @Prop({
    type: [{ userId: { type: String, required: true }, emoji: { type: String, required: true } }],
    default: [],
  })
  reactions!: Array<{ userId: string; emoji: string }>;
}

export const MessageSchema = SchemaFactory.createForClass(Message);
MessageSchema.index({ coupleId: 1, createdAt: -1, _id: -1 });
MessageSchema.index({ coupleId: 1, senderUserId: 1, clientMessageId: 1 }, { unique: true });
