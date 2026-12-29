import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { randomUUID } from 'node:crypto';

import {
  countOf,
  olderThan,
  PAGE,
  type Page,
  pageInMemory,
  type PageQuery,
  toPage,
} from '../common/paging';
import { COUPLES_REPOSITORY, type CouplesRepository } from '../couples/couples.repository';
import { MAX_TEAM_TEXT } from '../notifications/app-notification.schema';
import { USERS_REPOSITORY, type UsersRepository } from '../users/users.repository';
import { TeamLetters } from './team-letters';

export const ANNOUNCEMENTS = Symbol('ANNOUNCEMENTS');
export const AUDIENCES = ['everyone', 'paired', 'alone'] as const;
export type Audience = (typeof AUDIENCES)[number];
export const MAX_TITLE = 60;
/** People gone through in one step, and how many of them are written to at the same time. */
const STEP = 100;
const AT_ONCE = 20;

@Schema({ collection: 'admin_announcements' })
export class Announcement {
  @Prop({ type: Date, required: true }) at!: Date;
  @Prop({ required: true, maxlength: 80 }) by!: string;
  @Prop({ required: true, maxlength: MAX_TITLE }) title!: string;
  @Prop({ required: true, maxlength: MAX_TEAM_TEXT }) text!: string;
  @Prop({ type: String, required: true, enum: AUDIENCES }) audience!: Audience;
  @Prop({ type: String, required: true, enum: ['sending', 'sent', 'taken-back'] })
  state!: 'sending' | 'sent' | 'taken-back';
  /** About how many it is for, as it was when it began. */
  @Prop({ type: Number, required: true }) total!: number;
  @Prop({ type: Number, required: true, default: 0 }) reached!: number;
  /** The last person gone through: from there it goes on, also after the page was closed. */
  @Prop({ type: String }) cursor?: string;
}
export const AnnouncementSchema = SchemaFactory.createForClass(Announcement);

type NewAnnouncement = Pick<Announcement, 'at' | 'by' | 'title' | 'text' | 'audience' | 'total'>;
export type StoredAnnouncement = Omit<Announcement, never> & { id: string };

export interface AnnouncementStore {
  add(one: NewAnnouncement): Promise<StoredAnnouncement>;
  find(id: string): Promise<StoredAnnouncement | undefined>;
  /** The newest first. */
  list(query: PageQuery): Promise<Page<StoredAnnouncement>>;
  addReached(id: string, more: number): Promise<void>;
  /** On to `cursor`, unless another step was faster or it was taken back. */
  goOn(one: StoredAnnouncement, cursor: string | undefined, done: boolean): Promise<void>;
  setTakenBack(id: string): Promise<void>;
}

@Injectable()
export class InMemoryAnnouncements implements AnnouncementStore {
  private readonly all = new Map<string, StoredAnnouncement>();
  private change(id: string, change: Partial<StoredAnnouncement>) {
    const known = this.all.get(id);
    if (known) this.all.set(id, { ...known, ...change });
  }
  async add(one: NewAnnouncement) {
    const stored = { ...one, id: randomUUID(), state: 'sending' as const, reached: 0 };
    this.all.set(stored.id, stored);
    return stored;
  }
  async find(id: string) {
    return this.all.get(id);
  }
  async list(query: PageQuery) {
    return pageInMemory([...this.all.values()].reverse(), query, ({ id }) => id);
  }
  async addReached(id: string, more: number) {
    this.change(id, { reached: (this.all.get(id)?.reached ?? 0) + more });
  }
  async goOn({ id, cursor: from }: StoredAnnouncement, cursor: string | undefined, done: boolean) {
    const known = this.all.get(id);
    if (known?.state !== 'sending' || known.cursor !== from) return;
    this.change(id, { cursor, ...(done ? { state: 'sent' } : {}) });
  }
  async setTakenBack(id: string) {
    this.change(id, { state: 'taken-back' });
  }
}

const toStored = ({ _id, ...one }: Announcement & { _id: unknown }): StoredAnnouncement => ({
  ...one,
  id: String(_id),
});

@Injectable()
export class MongoAnnouncements implements AnnouncementStore {
  constructor(
    @InjectModel(Announcement.name, 'DATABASE_CONNECTION')
    private readonly model: Model<Announcement>,
  ) {}
  async add(one: NewAnnouncement) {
    return toStored((await this.model.create({ ...one, state: 'sending' })).toObject());
  }
  async find(id: string) {
    const value = isValidObjectId(id) ? await this.model.findById(id).lean().exec() : null;
    return value ? toStored(value) : undefined;
  }
  async list({ before, total }: PageQuery) {
    const [values, count] = await Promise.all([
      this.model
        .find(olderThan<Announcement>({}, before))
        .sort({ _id: -1 })
        .limit(PAGE + 1)
        .lean()
        .exec(),
      total ? countOf(this.model, {}) : undefined,
    ]);
    return toPage(values.map(toStored), ({ id }) => id, count);
  }
  async addReached(id: string, more: number) {
    await this.model.updateOne({ _id: id }, { $inc: { reached: more } }).exec();
  }
  async goOn({ id, cursor: from }: StoredAnnouncement, cursor: string | undefined, done: boolean) {
    await this.model
      .updateOne(
        { _id: id, state: 'sending', cursor: from ?? { $exists: false } },
        { $set: { ...(cursor ? { cursor } : {}), ...(done ? { state: 'sent' } : {}) } },
      )
      .exec();
  }
  async setTakenBack(id: string) {
    await this.model.updateOne({ _id: id }, { $set: { state: 'taken-back' } }).exec();
  }
}

/**
 * News to many people. The admin page asks for one step after the other, so nothing runs on its own in
 * the background and an announcement that was interrupted goes on where it stopped.
 */
@Injectable()
export class AnnouncementsService {
  constructor(
    @Inject(ANNOUNCEMENTS) private readonly store: AnnouncementStore,
    @Inject(USERS_REPOSITORY) private readonly users: UsersRepository,
    @Inject(COUPLES_REPOSITORY) private readonly couples: CouplesRepository,
    private readonly letters: TeamLetters,
  ) {}

  /** About how many people each of them is. */
  async sizes(): Promise<Record<Audience, number>> {
    const [everyone, couples] = await Promise.all([
      this.users.count(),
      this.couples.countConnected(),
    ]);
    const paired = Math.min(everyone, couples * 2);
    return { everyone, paired, alone: everyone - paired };
  }

  list(query: PageQuery): Promise<Page<StoredAnnouncement>> {
    return this.store.list(query);
  }

  async begin(by: string, one: Pick<Announcement, 'title' | 'text' | 'audience'>) {
    const total = (await this.sizes())[one.audience];
    return this.store.add({ ...one, by, at: new Date(), total });
  }

  async known(id: string): Promise<StoredAnnouncement> {
    const one = await this.store.find(id);
    if (!one) throw new NotFoundException('This announcement does not exist');
    return one;
  }

  async step(id: string): Promise<StoredAnnouncement> {
    const one = await this.known(id);
    if (one.state !== 'sending') return one;
    const people = await this.users.reachable({ before: one.cursor, limit: STEP }, new Date());
    const to = await this.among(people, one.audience);
    for (let from = 0; from < to.length; from += AT_ONCE) {
      const arrived = await Promise.all(
        to
          .slice(from, from + AT_ONCE)
          .map((userId) =>
            this.letters.send(userId, { kind: 'news', id, title: one.title, body: one.text }),
          ),
      );
      // Counted as it goes, so that the number is right also after a step that broke off.
      await this.store.addReached(id, arrived.filter(Boolean).length);
    }
    await this.store.goOn(one, people.at(-1) ?? one.cursor, people.length < STEP);
    const after = await this.known(id);
    // Taken back while this step was still writing to people.
    if (after.state === 'taken-back') await this.letters.takeBack({ kind: 'news', id });
    return after;
  }

  private async among(people: string[], audience: Audience): Promise<string[]> {
    if (audience === 'everyone' || people.length === 0) return people;
    const couples = await this.couples.connectedAmong(people);
    const paired = new Set(couples.flatMap(({ userIds }) => userIds));
    return people.filter((id) => paired.has(id) === (audience === 'paired'));
  }

  /** Out of every inbox. Who has read it has read it. */
  async takeBack(id: string): Promise<StoredAnnouncement> {
    const one = await this.known(id);
    if (one.state === 'taken-back') throw new ConflictException('It is taken back already');
    await this.store.setTakenBack(id);
    await this.letters.takeBack({ kind: 'news', id });
    return this.known(id);
  }
}
