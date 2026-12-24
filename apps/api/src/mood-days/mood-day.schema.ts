import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

/** What a whole day can be; a feeling of the moment is something else (talk-feelings). */
export const DAY_MOODS = ['happy', 'loved', 'calm', 'tired', 'sad', 'angry'] as const;
export type DayMood = (typeof DAY_MOODS)[number];

export type MoodDayDocument = HydratedDocument<MoodDay>;

/** One person's mood of one day, seen by their partner. Removed when the couple ends. */
@Schema({ collection: 'moodDays', timestamps: true })
export class MoodDay {
  @Prop({ required: true })
  coupleId!: string;

  @Prop({ required: true })
  userId!: string;

  /** The day on their own calendar, YYYY-MM-DD. */
  @Prop({ required: true })
  day!: string;

  @Prop({ type: String, required: true, enum: DAY_MOODS })
  mood!: DayMood;
}

export const MoodDaySchema = SchemaFactory.createForClass(MoodDay);
MoodDaySchema.index({ coupleId: 1, userId: 1, day: 1 }, { unique: true });
MoodDaySchema.index({ coupleId: 1, day: -1 });
