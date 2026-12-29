import { Injectable } from '@nestjs/common';
import { InjectModel, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { isValidObjectId, Model, type QueryFilter } from 'mongoose';
import { randomUUID } from 'node:crypto';

import {
  containing,
  countOf,
  has,
  olderThan,
  PAGE,
  type Page,
  pageInMemory,
  type PageQuery,
  toPage,
} from '../common/paging';

export const FEEDBACK_REPOSITORY = Symbol('FEEDBACK_REPOSITORY');

export const FEEDBACK_KINDS = ['idea', 'problem', 'praise', 'other'] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export const FEEDBACK_STATUSES = ['new', 'doing', 'done'] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];
export const MAX_FEEDBACK = 1000;

/** What someone wrote to the team under Profile, Feedback. Goes with their account. */
@Schema({ collection: 'feedback' })
export class Feedback {
  @Prop({ required: true }) userId!: string;
  /** Made up by the phone, so that sending it again does not make two. */
  @Prop({ required: true, maxlength: 64 }) clientFeedbackId!: string;
  @Prop({ type: String, required: true, enum: FEEDBACK_KINDS }) kind!: FeedbackKind;
  @Prop({ required: true, maxlength: MAX_FEEDBACK }) text!: string;
  @Prop({ type: String, maxlength: 40 }) appVersion?: string;
  @Prop({ type: String, maxlength: 40 }) system?: string;
  @Prop({ type: String, required: true, enum: FEEDBACK_STATUSES }) status!: FeedbackStatus;
  @Prop({ type: Date, required: true }) createdAt!: Date;
}
export const FeedbackSchema = SchemaFactory.createForClass(Feedback);
FeedbackSchema.index({ userId: 1, clientFeedbackId: 1 }, { unique: true });
FeedbackSchema.index({ status: 1, _id: -1 });

export type NewFeedback = Omit<Feedback, 'status'>;
export type StoredFeedback = Omit<Feedback, 'clientFeedbackId'> & { id: string };
export interface FeedbackSearch extends PageQuery {
  /** With `text`: what these people wrote is found too, not only what has the text in it. */
  userIds?: string[];
  status?: FeedbackStatus;
  kind?: FeedbackKind;
}

export interface FeedbackRepository {
  addOnce(feedback: NewFeedback): Promise<void>;
  /** The newest first. */
  search(query: FeedbackSearch): Promise<Page<StoredFeedback>>;
  setStatus(id: string, status: FeedbackStatus): Promise<StoredFeedback | undefined>;
  countNew(): Promise<number>;
}

@Injectable()
export class InMemoryFeedbackRepository implements FeedbackRepository {
  private readonly all = new Map<string, NewFeedback & StoredFeedback>();

  async addOnce(feedback: NewFeedback) {
    const known = [...this.all.values()].some(
      ({ userId, clientFeedbackId }) =>
        userId === feedback.userId && clientFeedbackId === feedback.clientFeedbackId,
    );
    const id = randomUUID();
    if (!known) this.all.set(id, { ...feedback, id, status: 'new' });
  }
  async search({ text, userIds, status, kind, ...page }: FeedbackSearch) {
    const found = [...this.all.values()]
      .reverse()
      .filter(
        (one) =>
          (has(text, one.text) || userIds?.includes(one.userId)) &&
          (!status || one.status === status) &&
          (!kind || one.kind === kind),
      );
    return pageInMemory<StoredFeedback>(found, page, ({ id }) => id);
  }
  async setStatus(id: string, status: FeedbackStatus) {
    const known = this.all.get(id);
    if (!known) return undefined;
    this.all.set(id, { ...known, status });
    return this.all.get(id);
  }
  async countNew() {
    return [...this.all.values()].filter(({ status }) => status === 'new').length;
  }
}

const SHOWN = 'userId kind text appVersion system status createdAt';
const toStored = ({ _id, ...one }: Feedback & { _id: unknown }): StoredFeedback => ({
  ...one,
  id: String(_id),
});

@Injectable()
export class MongoFeedbackRepository implements FeedbackRepository {
  constructor(
    @InjectModel(Feedback.name, 'DATABASE_CONNECTION') private readonly model: Model<Feedback>,
  ) {}

  async addOnce(feedback: NewFeedback) {
    await this.model.create({ ...feedback, status: 'new' }).catch((error: { code?: number }) => {
      // 11000: it arrived before.
      if (error.code !== 11000) throw error;
    });
  }
  async search({ text, userIds, status, kind, before, total }: FeedbackSearch) {
    const wanted: QueryFilter<Feedback> = {
      ...(status ? { status } : {}),
      ...(kind ? { kind } : {}),
      ...(text ? { $or: [{ text: containing(text) }, { userId: { $in: userIds ?? [] } }] } : {}),
    };
    const [values, count] = await Promise.all([
      this.model
        .find(olderThan(wanted, before))
        .sort({ _id: -1 })
        .limit(PAGE + 1)
        .select(SHOWN)
        .lean()
        .exec(),
      total ? countOf(this.model, wanted) : undefined,
    ]);
    return toPage(values.map(toStored), ({ id }) => id, count);
  }
  async setStatus(id: string, status: FeedbackStatus) {
    if (!isValidObjectId(id)) return undefined;
    const value = await this.model
      .findByIdAndUpdate(id, { $set: { status } }, { returnDocument: 'after' })
      .select(SHOWN)
      .lean()
      .exec();
    return value ? toStored(value) : undefined;
  }
  countNew() {
    return this.model.countDocuments({ status: 'new' }).exec();
  }
}
