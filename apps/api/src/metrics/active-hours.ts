import { Controller, Get, Inject, Injectable } from '@nestjs/common';
import { InjectModel, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { AdminOnly } from '../admin/admin.guard';
import { INDIA_MS } from '../common/india-days';

const HOUR_MS = 60 * 60 * 1000;
const KEPT_SECONDS = 90 * 24 * 60 * 60;
const SHOWN = 24;
export const ACTIVE_HOURS = Symbol('ACTIVE_HOURS');

/** Hours begin where they do on a clock in India. */
export const hourOf = (at: Date): Date =>
  new Date(Math.floor((+at + INDIA_MS) / HOUR_MS) * HOUR_MS - INDIA_MS);

/** How many different people had the app open in one hour. Only the number: never who. */
@Schema({ collection: 'active_hours' })
export class ActiveHour {
  @Prop({ type: Date, required: true, unique: true, expires: KEPT_SECONDS }) hour!: Date;
  @Prop({ type: Number, required: true }) people!: number;
}
export const ActiveHourSchema = SchemaFactory.createForClass(ActiveHour);

export interface ActiveHoursStore {
  addOne(hour: Date): Promise<void>;
  /** The oldest first. Hours without anybody are missing. */
  since(hour: Date): Promise<Array<{ hour: Date; people: number }>>;
  /** Before this nothing was counted. */
  first(): Promise<Date | undefined>;
}

@Injectable()
export class InMemoryActiveHours implements ActiveHoursStore {
  private readonly hours = new Map<number, number>();
  async addOne(hour: Date) {
    this.hours.set(+hour, (this.hours.get(+hour) ?? 0) + 1);
  }
  async since(from: Date) {
    return [...this.hours]
      .filter(([hour]) => hour >= +from)
      .map(([hour, people]) => ({ hour: new Date(hour), people }));
  }
  async first() {
    return this.hours.size > 0 ? new Date(Math.min(...this.hours.keys())) : undefined;
  }
}

@Injectable()
export class MongoActiveHours implements ActiveHoursStore {
  constructor(
    @InjectModel(ActiveHour.name, 'DATABASE_CONNECTION') private readonly model: Model<ActiveHour>,
  ) {}
  async addOne(hour: Date) {
    const add = () =>
      this.model.updateOne({ hour }, { $inc: { people: 1 } }, { upsert: true }).exec();
    // Two people opening a new hour at the same moment: one of them finds it made already.
    await add().catch((error: { code?: number }) => {
      if (error.code !== 11000) throw error;
      return add();
    });
  }
  since(hour: Date) {
    return this.model
      .find({ hour: { $gte: hour } })
      .select('-_id hour people')
      .sort({ hour: 1 })
      .lean()
      .exec();
  }
  async first() {
    const value = await this.model.findOne().sort({ hour: 1 }).select('hour').lean().exec();
    return value?.hour;
  }
}

/** A failure here never touches the app, and nobody waits for it. */
@Injectable()
export class ActiveHours {
  constructor(@Inject(ACTIVE_HOURS) private readonly store: ActiveHoursStore) {}
  private whoIsHere: () => Promise<number> = async () => 0;

  askWhoIsHere(ask: () => Promise<number>): void {
    this.whoIsHere = ask;
  }

  /**
   * Someone was there `at` this moment, and at `before` the time before that. Phones connect again
   * every 15 minutes, so whoever stays is counted in each hour, and once.
   */
  seen(at: Date, before?: Date): void {
    if (before && hourOf(before) >= hourOf(at)) return;
    void this.store.addOne(hourOf(at)).catch(() => undefined);
  }

  /** The last 24 hours up to the one that runs. Without a number: nothing was counted yet then. */
  async lastDay(now = new Date()) {
    const current = hourOf(now);
    const from = new Date(+current - (SHOWN - 1) * HOUR_MS);
    const [counted, first, here] = await Promise.all([
      this.store.since(from),
      this.store.first(),
      this.whoIsHere(),
    ]);
    const people = new Map(counted.map((one) => [+one.hour, one.people]));
    const begin = first ?? current;
    return {
      now: here,
      hours: Array.from({ length: SHOWN }, (_, index) => {
        const hour = new Date(+from + index * HOUR_MS);
        const count = people.get(+hour) ?? 0;
        return {
          at: hour.toISOString(),
          // Somebody who came before this hour began is only counted at their next connection.
          ...(+hour === +current
            ? { people: Math.max(count, here) }
            : hour >= begin
              ? { people: count }
              : {}),
        };
      }),
      ...(begin > from ? { countedSince: begin.toISOString() } : {}),
    };
  }
}

@Controller('admin/active-hours')
@AdminOnly('metrics')
export class ActiveHoursController {
  constructor(private readonly hours: ActiveHours) {}
  @Get()
  async lastDay() {
    return { success: true, data: await this.hours.lastDay() };
  }
}
