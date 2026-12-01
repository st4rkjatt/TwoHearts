import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type TalkSessionDocument = HydratedDocument<TalkSession>;

/** What a couple's two phones must agree on. Names, looks and rooms stay on the users. */
@Schema({ collection: 'talkSessions', timestamps: true })
export class TalkSession {
  @Prop({ required: true, unique: true })
  coupleId!: string;

  /** Goes up by one with every change, so a phone can tell an old state from a new one. */
  @Prop({ required: true, min: 1 })
  version!: number;
}

export const TalkSessionSchema = SchemaFactory.createForClass(TalkSession);
