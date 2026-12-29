import { Injectable } from '@nestjs/common';
import { InjectModel, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { isValidObjectId, Model, type QueryFilter, Schema as MongooseSchema } from 'mongoose';
import { randomUUID } from 'node:crypto';

import {
  cursorId,
  olderThan,
  PAGE,
  type Page,
  pageInMemory,
  type PageQuery,
  toPage,
} from '../common/paging';

export const REPORTS_REPOSITORY = Symbol('REPORTS_REPOSITORY');

export const REPORT_CATEGORIES = [
  'harassment',
  'threat',
  'sexual',
  'minor',
  'impersonation',
  'spam',
  'other',
] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];
export const REPORT_STATUSES = ['open', 'reviewing', 'resolved', 'dismissed'] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

/** One message the reporter chose to show. Nothing is ever added that they did not choose. */
export type ReportedMessage = {
  messageId: string;
  senderUserId: string;
  sentAt: Date;
  text: string;
  /** False for a sealed message: the server never saw its words and has them from the reporter. */
  confirmed: boolean;
};
/** Looked at before everything else. */
export const URGENT_CATEGORIES: readonly ReportCategory[] = ['minor', 'threat'];
const OTHER_CATEGORIES = REPORT_CATEGORIES.filter((one) => !URGENT_CATEGORIES.includes(one));
export type ReportStep = {
  at: Date;
  status: ReportStatus;
  note?: string;
  /** Who of the team; missing on the first step and on older ones. */
  by?: string;
};

const ReportedMessageSchema = new MongooseSchema<ReportedMessage>(
  { messageId: String, senderUserId: String, sentAt: Date, text: String, confirmed: Boolean },
  { _id: false },
);
const ReportStepSchema = new MongooseSchema<ReportStep>(
  { at: Date, status: String, note: String, by: String },
  { _id: false },
);

@Schema({ collection: 'safety_reports' })
export class SafetyReport {
  @Prop({ required: true }) reporterUserId!: string;
  @Prop({ required: true, index: true }) reportedUserId!: string;
  @Prop({ type: String }) coupleId?: string;
  /** Made up by the phone, so that a report that is sent again stays one report. */
  @Prop({ required: true, maxlength: 64 }) clientReportId!: string;
  @Prop({ required: true, enum: REPORT_CATEGORIES }) category!: ReportCategory;
  @Prop({ type: String, maxlength: 1000 }) details?: string;
  @Prop({ type: [ReportedMessageSchema], default: [] }) messages!: ReportedMessage[];
  @Prop({ required: true, enum: REPORT_STATUSES, default: 'open' }) status!: ReportStatus;
  @Prop({ type: [ReportStepSchema], default: [] }) history!: ReportStep[];
  @Prop({ type: Date, required: true }) createdAt!: Date;
}
export const SafetyReportSchema = SchemaFactory.createForClass(SafetyReport);
SafetyReportSchema.index({ reporterUserId: 1, clientReportId: 1 }, { unique: true });
SafetyReportSchema.index({ status: 1, category: 1, _id: 1 });
SafetyReportSchema.index({ status: 1, _id: -1 });

export type StoredReport = {
  id: string;
  reporterUserId: string;
  reportedUserId: string;
  coupleId?: string;
  clientReportId: string;
  category: ReportCategory;
  details?: string;
  messages: ReportedMessage[];
  status: ReportStatus;
  history: ReportStep[];
  createdAt: Date;
};
export type ReportCount = { status?: ReportStatus; urgent?: boolean; reportedUserId?: string };
const isUrgent = (category: ReportCategory) => URGENT_CATEGORIES.includes(category);
export type CreateReport = Omit<StoredReport, 'id' | 'status' | 'history'>;

/** Without the words and messages: those only when one report is opened. */
export type ListedReport = Omit<StoredReport, 'details' | 'messages' | 'history' | 'coupleId'> & {
  messageCount: number;
  hasDetails: boolean;
};
export interface ReportSearch extends Omit<PageQuery, 'text'> {
  status: ReportStatus;
  category?: ReportCategory;
  /** From or about one of these people. */
  userIds?: string[];
}
/** Nobody waits for these any more. */
const isClosed = (status: ReportStatus) => status === 'resolved' || status === 'dismissed';

export interface ReportsRepository {
  create(input: CreateReport): Promise<{ report: StoredReport; created: boolean }>;
  /** How many wait, or are about one person. */
  count(what: ReportCount): Promise<number>;
  /**
   * What waits: the urgent ones, then the others; each oldest first, so that whoever waited longest is
   * looked at first. What is closed: the newest first.
   */
  search(query: ReportSearch): Promise<Page<ListedReport>>;
  findById(id: string): Promise<StoredReport | undefined>;
  addStep(id: string, step: ReportStep): Promise<StoredReport | undefined>;
}

@Injectable()
export class InMemoryReportsRepository implements ReportsRepository {
  private readonly reports = new Map<string, StoredReport>();

  async create(input: CreateReport) {
    const existing = [...this.reports.values()].find(
      (report) =>
        report.reporterUserId === input.reporterUserId &&
        report.clientReportId === input.clientReportId,
    );
    if (existing) return { report: existing, created: false };
    const report: StoredReport = {
      ...input,
      id: randomUUID(),
      status: 'open',
      history: [{ at: input.createdAt, status: 'open' }],
    };
    this.reports.set(report.id, report);
    return { report, created: true };
  }
  async search({ status, category, userIds, ...page }: ReportSearch) {
    const found = [...this.reports.values()].filter(
      (report) =>
        report.status === status &&
        (!category || report.category === category) &&
        (!userIds ||
          [report.reporterUserId, report.reportedUserId].some((id) => userIds.includes(id))),
    );
    const inOrder = isClosed(status)
      ? found.reverse()
      : [
          ...found.filter((report) => isUrgent(report.category)),
          ...found.filter((report) => !isUrgent(report.category)),
        ];
    return pageInMemory<ListedReport>(
      inOrder.map(({ details, messages, history, coupleId, ...report }) => {
        void history;
        void coupleId;
        return { ...report, messageCount: messages.length, hasDetails: Boolean(details) };
      }),
      page,
      ({ id }) => id,
    );
  }
  async count({ status, urgent, reportedUserId }: ReportCount) {
    return [...this.reports.values()].filter(
      (report) =>
        (!status || report.status === status) &&
        (!urgent || isUrgent(report.category)) &&
        (!reportedUserId || report.reportedUserId === reportedUserId),
    ).length;
  }
  async findById(id: string) {
    return this.reports.get(id);
  }
  async addStep(id: string, step: ReportStep) {
    const report = this.reports.get(id);
    if (!report) return undefined;
    const updated = { ...report, status: step.status, history: [...report.history, step] };
    this.reports.set(id, updated);
    return updated;
  }
}

function toStored(value: SafetyReport & { _id: unknown }): StoredReport {
  return {
    id: String(value._id),
    reporterUserId: value.reporterUserId,
    reportedUserId: value.reportedUserId,
    ...(value.coupleId ? { coupleId: value.coupleId } : {}),
    clientReportId: value.clientReportId,
    category: value.category,
    ...(value.details ? { details: value.details } : {}),
    messages: value.messages ?? [],
    status: value.status,
    history: value.history ?? [],
    createdAt: value.createdAt,
  };
}

@Injectable()
export class MongoReportsRepository implements ReportsRepository {
  constructor(
    @InjectModel(SafetyReport.name, 'DATABASE_CONNECTION')
    private readonly model: Model<SafetyReport>,
  ) {}

  async create(input: CreateReport) {
    const { reporterUserId, clientReportId } = input;
    const earlier = async () => {
      const value = await this.model.findOne({ reporterUserId, clientReportId }).lean().exec();
      return value ? toStored(value) : undefined;
    };
    const existing = await earlier();
    if (existing) return { report: existing, created: false };
    try {
      const created = await this.model.create({
        ...input,
        status: 'open',
        history: [{ at: input.createdAt, status: 'open' }],
      });
      return { report: toStored(created.toObject()), created: true };
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      const report = await earlier();
      if (!report) throw error;
      return { report, created: false };
    }
  }
  async search({ status, category, userIds, before, total }: ReportSearch) {
    const wanted: QueryFilter<SafetyReport> = {
      status,
      ...(category ? { category } : {}),
      ...(userIds
        ? { $or: [{ reporterUserId: { $in: userIds } }, { reportedUserId: { $in: userIds } }] }
        : {}),
    };
    const [rows, count] = await Promise.all([
      isClosed(status)
        ? this.rows(olderThan<SafetyReport>(wanted, before), -1, PAGE + 1)
        : this.waitingRows(wanted, category, before),
      total ? this.model.countDocuments(wanted).exec() : undefined,
    ]);
    const inFirstPart = (row: ListedReport) => !isClosed(status) && isUrgent(row.category);
    return toPage(rows, (row) => (inFirstPart(row) ? `urgent-${row.id}` : row.id), count);
  }

  /** Two lists after each other. The cursor says in which of them the page before ended. */
  private async waitingRows(
    wanted: QueryFilter<SafetyReport>,
    category?: ReportCategory,
    before = '',
  ): Promise<ListedReport[]> {
    const inUrgent = !before || before.startsWith('urgent-');
    const id = before.replace('urgent-', '');
    const after = id ? { _id: { $gt: cursorId(id) } } : {};
    if (category) return this.rows({ $and: [wanted, after] }, 1, PAGE + 1);
    const of = (categories: readonly ReportCategory[], from: object, size: number) =>
      this.rows({ $and: [wanted, { category: { $in: categories } }, from] }, 1, size);
    const urgent = inUrgent ? await of(URGENT_CATEGORIES, after, PAGE + 1) : [];
    // A limit of 0 would mean all of them.
    if (urgent.length > PAGE) return urgent;
    const others = await of(OTHER_CATEGORIES, inUrgent ? {} : after, PAGE + 1 - urgent.length);
    return [...urgent, ...others];
  }

  private async rows(wanted: QueryFilter<SafetyReport>, order: 1 | -1, limit: number) {
    const values = await this.model
      .find(wanted, {
        reporterUserId: 1,
        reportedUserId: 1,
        clientReportId: 1,
        category: 1,
        status: 1,
        createdAt: 1,
        messageCount: { $size: { $ifNull: ['$messages', []] } },
        hasDetails: { $gt: [{ $strLenCP: { $ifNull: ['$details', ''] } }, 0] },
      })
      .sort({ _id: order })
      .limit(limit)
      .lean<Array<Omit<ListedReport, 'id'> & { _id: unknown }>>()
      .exec();
    return values.map(({ _id, ...row }): ListedReport => ({ ...row, id: String(_id) }));
  }
  count({ status, urgent, reportedUserId }: ReportCount) {
    return this.model
      .countDocuments({
        ...(status ? { status } : {}),
        ...(urgent ? { category: { $in: URGENT_CATEGORIES } } : {}),
        ...(reportedUserId ? { reportedUserId } : {}),
      })
      .exec();
  }
  async findById(id: string) {
    if (!isValidObjectId(id)) return undefined;
    const value = await this.model.findById(id).lean().exec();
    return value ? toStored(value) : undefined;
  }
  async addStep(id: string, step: ReportStep) {
    if (!isValidObjectId(id)) return undefined;
    const value = await this.model
      .findByIdAndUpdate(
        id,
        { $set: { status: step.status }, $push: { history: step } },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    return value ? toStored(value) : undefined;
  }
}
