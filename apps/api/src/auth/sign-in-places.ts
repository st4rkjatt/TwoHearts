import { Inject, Injectable } from '@nestjs/common';
import { InjectModel, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { Model } from 'mongoose';

import { type Caller, networkOf } from './caller';

const KEPT_SECONDS = 90 * 24 * 60 * 60;
const HOUR_MS = 60 * 60 * 1000;
/** A phone asks for a new pass every 15 minutes. That it is still there is written down this seldom. */
const STILL_THERE_MS = 6 * HOUR_MS;
/** From here on a phone is one that many accounts share. A couple with one phone has two. */
export const MANY_ACCOUNTS = 3;
/** Nobody looks through more accounts of one phone or address than this. */
const MOST = 1000;
export const SIGN_IN_PLACES = Symbol('SIGN_IN_PLACES');

/** An account, a phone and an address that were used together. Gone 90 days after the last time. */
@Schema({ collection: 'sign_in_places' })
export class SignInPlace {
  @Prop({ required: true }) userId!: string;
  @Prop({ required: true }) network!: string;
  /** Empty for an app that does not say it yet. A new installation is a new phone. */
  @Prop({ type: String, default: '' }) phone!: string;
  @Prop({ required: true }) ip!: string;
  @Prop({ type: String }) build?: string;
  /** The account was made here. */
  @Prop({ type: Boolean }) joined?: boolean;
  @Prop({ type: Date, required: true }) firstAt!: Date;
  @Prop({ type: Date, required: true, expires: KEPT_SECONDS }) lastAt!: Date;
}
export const SignInPlaceSchema = SchemaFactory.createForClass(SignInPlace);
SignInPlaceSchema.index({ userId: 1, network: 1, phone: 1 }, { unique: true });
SignInPlaceSchema.index({ phone: 1, userId: 1 });
SignInPlaceSchema.index({ network: 1, userId: 1 });

export type StoredPlace = Omit<SignInPlace, never>;
type Used = Omit<StoredPlace, 'firstAt'>;

export interface PlaceStore {
  note(place: Used): Promise<void>;
  /** The last used first. */
  of(userId: string, limit: number): Promise<StoredPlace[]>;
  joinedOn(phone: string, since: Date): Promise<number>;
  peopleOn(where: { phone: string } | { network: string }, limit: number): Promise<string[]>;
  /** Everybody on a phone that has at least so many accounts. */
  peopleOnShared(least: number, limit: number): Promise<string[]>;
}

@Injectable()
export class InMemoryPlaceStore implements PlaceStore {
  private places: StoredPlace[] = [];

  async note({ joined, ...place }: Used) {
    const known = this.places.find(
      ({ userId, network, phone }) =>
        userId === place.userId && network === place.network && phone === place.phone,
    );
    if (known) Object.assign(known, place);
    else this.places.push({ ...place, firstAt: place.lastAt, ...(joined ? { joined } : {}) });
  }
  async of(userId: string, limit: number) {
    return this.places
      .filter((place) => place.userId === userId)
      .sort((a, b) => +b.lastAt - +a.lastAt)
      .slice(0, limit);
  }
  async joinedOn(phone: string, since: Date) {
    return this.places.filter((one) => one.phone === phone && one.joined && one.firstAt >= since)
      .length;
  }
  async peopleOn(where: { phone: string } | { network: string }, limit: number) {
    const here = this.places.filter((one) =>
      'phone' in where ? one.phone === where.phone : one.network === where.network,
    );
    return [...new Set(here.map(({ userId }) => userId))].slice(0, limit);
  }
  async peopleOnShared(least: number, limit: number) {
    const phones = new Set(this.places.map(({ phone }) => phone).filter(Boolean));
    const each = await Promise.all([...phones].map((phone) => this.peopleOn({ phone }, limit)));
    return [...new Set(each.filter((people) => people.length >= least).flat())].slice(0, limit);
  }
}

@Injectable()
export class MongoPlaceStore implements PlaceStore {
  constructor(
    @InjectModel(SignInPlace.name, 'DATABASE_CONNECTION')
    private readonly model: Model<SignInPlace>,
  ) {}

  async note({ userId, network, phone, joined, ...place }: Used) {
    await this.model
      .updateOne(
        { userId, network, phone },
        {
          $set: place,
          $setOnInsert: { firstAt: place.lastAt, ...(joined ? { joined } : {}) },
        },
        { upsert: true },
      )
      .exec();
  }
  async of(userId: string, limit: number) {
    return this.model.find({ userId }).sort({ lastAt: -1 }).limit(limit).lean().exec();
  }
  async joinedOn(phone: string, since: Date) {
    return this.model.countDocuments({ phone, joined: true, firstAt: { $gte: since } }).exec();
  }
  async peopleOn(where: { phone: string } | { network: string }, limit: number) {
    const people = await this.model
      .aggregate<{ _id: string }>([
        { $match: where },
        { $group: { _id: '$userId' } },
        { $limit: limit },
      ])
      .exec();
    return people.map(({ _id }) => _id);
  }
  async peopleOnShared(least: number, limit: number) {
    const people = await this.model
      .aggregate<{ _id: string }>([
        { $match: { phone: { $gt: '' } } },
        { $group: { _id: { phone: '$phone', userId: '$userId' } } },
        { $group: { _id: '$_id.phone', people: { $push: '$_id.userId' } } },
        { $match: { [`people.${least - 1}`]: { $exists: true } } },
        { $unwind: '$people' },
        { $group: { _id: '$people' } },
        { $limit: limit },
      ])
      .exec();
    return people.map(({ _id }) => _id);
  }
}

/** Off unless SIGN_IN_PLACES is "on": the privacy policy has to say so first. */
const isOn = () => process.env.SIGN_IN_PLACES === 'on';

/**
 * From where an account is used, to find and stop people who make many of them. An address alone proves
 * nothing: mobile networks give one to thousands of phones at a time.
 */
@Injectable()
export class SignInPlaces {
  private readonly noted = new Map<string, number>();

  constructor(@Inject(SIGN_IN_PLACES) private readonly store: PlaceStore) {}

  get isOn(): boolean {
    return isOn();
  }

  async note(userId: string, caller: Caller, how: 'joined' | 'signed-in' | 'still-there') {
    if (!isOn() || !caller.ip) return;
    const { ip, phone = '', build } = caller;
    const network = networkOf(ip);
    const key = `${userId} ${network} ${phone}`;
    const now = Date.now();
    if (how === 'still-there' && now - (this.noted.get(key) ?? 0) < STILL_THERE_MS) return;
    if (this.noted.size >= 5000) this.noted.clear();
    this.noted.set(key, now);
    await this.store
      .note({
        userId,
        network,
        phone,
        ip,
        ...(build ? { build } : {}),
        ...(how === 'joined' ? { joined: true } : {}),
        lastAt: new Date(now),
      })
      // Nobody is kept out of their account because this could not be written down.
      .catch(() => this.noted.delete(key));
  }

  /** Who used this phone, and how many accounts were made on it in the last day. */
  async onPhone(phone?: string): Promise<{ people: string[]; joinedToday: number }> {
    if (!isOn() || !phone) return { people: [], joinedToday: 0 };
    const [people, joinedToday] = await Promise.all([
      this.store.peopleOn({ phone }, MOST),
      this.store.joinedOn(phone, new Date(Date.now() - 24 * HOUR_MS)),
    ]);
    return { people, joinedToday };
  }

  peopleAt(ip: string): Promise<string[]> {
    return this.store.peopleOn({ network: networkOf(ip) }, MOST);
  }

  peopleOnShared(): Promise<string[]> {
    return this.store.peopleOnShared(MANY_ACCOUNTS, MOST);
  }

  /** Where somebody was, who else used one of those phones, and how many others the newest address has. */
  async around(userId: string) {
    const places = await this.store.of(userId, 10);
    const phones = [...new Set(places.map(({ phone }) => phone).filter(Boolean))];
    const [each, there] = await Promise.all([
      Promise.all(phones.map((phone) => this.store.peopleOn({ phone }, MOST))),
      places[0] ? this.store.peopleOn({ network: places[0].network }, MOST) : [],
    ]);
    const others = (ids: string[]) => [...new Set(ids)].filter((id) => id !== userId);
    return { places, samePhone: others(each.flat()), sameAddress: others(there).length };
  }
}
