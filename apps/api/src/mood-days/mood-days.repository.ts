import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { DayMood, MoodDay } from './mood-day.schema';

export const MOOD_DAYS_REPOSITORY = Symbol('MOOD_DAYS_REPOSITORY');

export type StoredMoodDay = { coupleId: string; userId: string; day: string; mood: DayMood };

export interface MoodDaysRepository {
  set(entry: StoredMoodDay): Promise<void>;
  /** Of both people, the latest day first. */
  since(coupleId: string, day: string): Promise<StoredMoodDay[]>;
  remove(coupleId: string): Promise<void>;
}

@Injectable()
export class InMemoryMoodDaysRepository implements MoodDaysRepository {
  private entries: StoredMoodDay[] = [];

  async set(entry: StoredMoodDay): Promise<void> {
    this.entries = this.entries.filter(
      (e) => e.coupleId !== entry.coupleId || e.userId !== entry.userId || e.day !== entry.day,
    );
    this.entries.push({ ...entry });
  }

  async since(coupleId: string, day: string): Promise<StoredMoodDay[]> {
    return this.entries
      .filter((e) => e.coupleId === coupleId && e.day >= day)
      .sort((a, b) => b.day.localeCompare(a.day));
  }

  async remove(coupleId: string): Promise<void> {
    this.entries = this.entries.filter((e) => e.coupleId !== coupleId);
  }
}

@Injectable()
export class MongoMoodDaysRepository implements MoodDaysRepository {
  constructor(
    @InjectModel(MoodDay.name, 'DATABASE_CONNECTION') private readonly model: Model<MoodDay>,
  ) {}

  async set({ coupleId, userId, day, mood }: StoredMoodDay): Promise<void> {
    await this.model
      .updateOne(
        { coupleId, userId, day },
        { $set: { mood } },
        { upsert: true, runValidators: true },
      )
      .exec();
  }

  async since(coupleId: string, day: string): Promise<StoredMoodDay[]> {
    const found = await this.model
      .find({ coupleId, day: { $gte: day } })
      .sort({ day: -1 })
      .lean()
      .exec();
    return found.map((e) => ({ coupleId: e.coupleId, userId: e.userId, day: e.day, mood: e.mood }));
  }

  async remove(coupleId: string): Promise<void> {
    await this.model.deleteMany({ coupleId }).exec();
  }
}
