import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/** A hug one person left for the other at the door. One waits at a time from each of them. */
@Schema({ collection: 'door_hugs' })
export class DoorHug {
  @Prop({ required: true }) coupleId!: string;
  @Prop({ required: true }) fromUserId!: string;
  @Prop({ required: true, enum: ['waiting', 'accepted', 'declined', 'cancelled'] })
  state!: DoorHugState;
  @Prop({ required: true, maxlength: 64 }) clientActionId!: string;
  @Prop({ type: Date, required: true }) leftAt!: Date;
  /** Not answered by then, it is over. */
  @Prop({ type: Date, required: true }) expiresAt!: Date;
  @Prop({ type: Date, required: true, expires: 0 }) forgetAt!: Date;
}
export type DoorHugState = 'waiting' | 'accepted' | 'declined' | 'cancelled';
export const DoorHugSchema = SchemaFactory.createForClass(DoorHug);
DoorHugSchema.index({ coupleId: 1, fromUserId: 1, clientActionId: 1 }, { unique: true });
DoorHugSchema.index(
  { coupleId: 1, fromUserId: 1 },
  { name: 'one_waiting_hug', unique: true, partialFilterExpression: { state: 'waiting' } },
);

/** What one person said to the question of a day. The partner reads it only after answering too. */
@Schema({ collection: 'daily_answers' })
export class DailyAnswer {
  @Prop({ required: true }) coupleId!: string;
  @Prop({ required: true }) userId!: string;
  /** The day on their own calendar, YYYY-MM-DD. The same day has the same question for both. */
  @Prop({ required: true }) day!: string;
  @Prop({ required: true, maxlength: 280 }) answer!: string;
  @Prop({ type: Date, required: true }) answeredAt!: Date;
}
export const DailyAnswerSchema = SchemaFactory.createForClass(DailyAnswer);
DailyAnswerSchema.index({ coupleId: 1, day: 1, userId: 1 }, { unique: true });
