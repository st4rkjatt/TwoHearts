import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { InjectModel, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { INDIA_MS, indiaDayOf } from '../common/india-days';
import { daysAgo } from '../common/paging';
import { COUPLES_REPOSITORY, type CouplesRepository } from '../couples/couples.repository';
import { USERS_REPOSITORY, type UsersRepository } from '../users/users.repository';
import { TeamLetters } from './team-letters';

export const REMINDER_STORE = Symbol('REMINDER_STORE');
const NAME = 'partner-reminder';
const LOOK_EVERY_MS = 10 * 60 * 1000;
const PEOPLE_AT_ONCE = 100;
/** In the evening, by the clock in India. */
const FROM_HOUR = 18;
const TO_HOUR = 21;

/**
 * Who hears it, by the days since they joined. The spans are longer than a day so that a day on which the
 * server slept is made up for; nobody gets the same one twice.
 */
const TIMES = [
  { id: 'first', from: 1, to: 4 },
  { id: 'second', from: 7, to: 14 },
] as const;
const WORDS = {
  title: 'Feelmii is made for two',
  body: 'Your partner is not here yet. Send them your code: it takes a minute, and then this place is yours together.',
};

@Schema({ collection: 'admin_settings' })
export class ReminderSetting {
  @Prop({ type: String, required: true }) _id!: string;
  @Prop({ type: Boolean, required: true }) on!: boolean;
  @Prop({ type: String }) changedBy?: string;
  @Prop({ type: Date }) changedAt?: Date;
  /** The last day it ran, in India, and how many people it wrote to then. */
  @Prop({ type: String }) day?: string;
  @Prop({ type: Number }) reached?: number;
}
export const ReminderSettingSchema = SchemaFactory.createForClass(ReminderSetting);
export type Reminder = Omit<ReminderSetting, '_id'>;

export interface ReminderStore {
  get(): Promise<Reminder>;
  set(on: boolean, by: string, at: Date): Promise<void>;
  /** True for one caller a day, and only while it is on. */
  takeDay(day: string): Promise<boolean>;
  reached(day: string, count: number): Promise<void>;
}

@Injectable()
export class InMemoryReminder implements ReminderStore {
  private value: Reminder = { on: false };
  async get() {
    return this.value;
  }
  async set(on: boolean, changedBy: string, changedAt: Date) {
    this.value = { ...this.value, on, changedBy, changedAt };
  }
  async takeDay(day: string) {
    if (!this.value.on || this.value.day === day) return false;
    this.value = { ...this.value, day, reached: 0 };
    return true;
  }
  async reached(day: string, reached: number) {
    if (this.value.day === day) this.value = { ...this.value, reached };
  }
}

@Injectable()
export class MongoReminder implements ReminderStore {
  constructor(
    @InjectModel(ReminderSetting.name, 'DATABASE_CONNECTION')
    private readonly model: Model<ReminderSetting>,
  ) {}
  async get(): Promise<Reminder> {
    const value = await this.model.findById(NAME).select('-_id -__v').lean().exec();
    return (value as Reminder | null) ?? { on: false };
  }
  async set(on: boolean, changedBy: string, changedAt: Date) {
    await this.model
      .updateOne({ _id: NAME }, { $set: { on, changedBy, changedAt } }, { upsert: true })
      .exec();
  }
  async takeDay(day: string) {
    const { modifiedCount } = await this.model
      .updateOne({ _id: NAME, on: true, day: { $ne: day } }, { $set: { day, reached: 0 } })
      .exec();
    return modifiedCount > 0;
  }
  async reached(day: string, reached: number) {
    await this.model.updateOne({ _id: NAME, day }, { $set: { reached } }).exec();
  }
}

/** Asks people who are alone in the app to invite their partner, twice at most. Off until the team says so. */
@Injectable()
export class PartnerReminder implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(PartnerReminder.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject(REMINDER_STORE) private readonly store: ReminderStore,
    @Inject(USERS_REPOSITORY) private readonly users: UsersRepository,
    @Inject(COUPLES_REPOSITORY) private readonly couples: CouplesRepository,
    private readonly letters: TeamLetters,
  ) {}

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => {
      void this.look(new Date()).catch(() => this.logger.warn('The partner reminder failed'));
    }, LOOK_EVERY_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  async state() {
    return { ...(await this.store.get()), words: WORDS };
  }

  async turn(on: boolean, by: string) {
    await this.store.set(on, by, new Date());
    return this.state();
  }

  /** Once an evening. How many people it wrote to, or nothing when it is not the time. */
  async look(now: Date): Promise<number | undefined> {
    const hour = new Date(+now + INDIA_MS).getUTCHours();
    if (hour < FROM_HOUR || hour >= TO_HOUR) return undefined;
    const day = indiaDayOf(now);
    if (!(await this.store.takeDay(day))) return undefined;
    let reached = 0;
    for (const { id, from, to } of TIMES) {
      const joined = { from: daysAgo(to, +now), to: daysAgo(from, +now) };
      for (let before: string | undefined; ;) {
        const people = await this.users.reachable({ before, limit: PEOPLE_AT_ONCE, joined }, now);
        // Also not whose couple ended: "invite your partner" is the last thing they need to read.
        const had = await this.couples.everConnectedAmong(people);
        for (const userId of people) {
          if (had.has(userId)) continue;
          if (await this.letters.send(userId, { kind: 'nudge', id, ...WORDS })) reached++;
        }
        if (people.length < PEOPLE_AT_ONCE) break;
        before = people.at(-1);
      }
    }
    await this.store.reached(day, reached);
    return reached;
  }
}
