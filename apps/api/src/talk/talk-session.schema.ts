import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

import type { TalkFeeling } from './talk-feelings';
import type { PickedUpFlower, TalkFlower } from './talk-flowers';
import type { TalkAsk, TalkMoment } from './talk-moments';
import type { TalkPosture } from './talk-postures';
import type { TalkVisit } from './talk-visits';

export type TalkSessionDocument = HydratedDocument<TalkSession>;

/** What a couple's two phones must agree on. Names, looks and rooms stay on the users. */
@Schema({ collection: 'talkSessions', timestamps: true })
export class TalkSession {
  @Prop({ required: true, unique: true })
  coupleId!: string;

  /** Goes up by one with every change, so a phone can tell an old state from a new one. */
  @Prop({ required: true, min: 1 })
  version!: number;

  /** By user id. Removed together with the session when the couple ends. */
  @Prop({ type: Object, default: {} })
  feelings?: Record<string, TalkFeeling>;

  /** The rose waiting for each person, by user id. */
  @Prop({ type: Object, default: {} })
  flowers?: Record<string, TalkFlower>;

  /** Who stands or lies down rather than sits, by user id. */
  @Prop({ type: Object, default: {} })
  postures?: Record<string, TalkPosture>;

  /** The last moment each person played (a smile, a wave), by user id. */
  @Prop({ type: Object, default: {} })
  moments?: Record<string, TalkMoment>;

  /** The last time someone asked for a Together moment, answered or not. */
  @Prop({ type: Object })
  ask?: TalkAsk;

  /** The last rose each person picked up, by user id. */
  @Prop({ type: Object, default: {} })
  pickedUp?: Record<string, PickedUpFlower>;

  /** The last visit, running or over. */
  @Prop({ type: Object })
  visit?: TalkVisit;

  /** Until when a guest who was told "not now" lets it be, by user id. */
  @Prop({ type: Object, default: {} })
  knockAgainAt?: Record<string, Date>;

  /** Who is out of Talk while a knock or visit goes on, and since when, by user id (T5.8). */
  @Prop({ type: Object, default: {} })
  awaySince?: Record<string, Date>;

  /** The latest actions, so one that is sent again counts once. */
  @Prop({ type: [String], default: [] })
  recentActions?: string[];
}

export const TalkSessionSchema = SchemaFactory.createForClass(TalkSession);
