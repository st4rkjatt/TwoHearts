import { Injectable } from '@nestjs/common';
import { InjectModel, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { isValidObjectId, Model, Schema as MongooseSchema } from 'mongoose';
import { randomUUID } from 'node:crypto';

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
export type ReportStep = { at: Date; status: ReportStatus; note?: string };

const ReportedMessageSchema = new MongooseSchema<ReportedMessage>(
  { messageId: String, senderUserId: String, sentAt: Date, text: String, confirmed: Boolean },
  { _id: false },
);
const ReportStepSchema = new MongooseSchema<ReportStep>(
  { at: Date, status: String, note: String },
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
SafetyReportSchema.index({ status: 1, createdAt: 1 });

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
export type CreateReport = Omit<StoredReport, 'id' | 'status' | 'history'>;

export interface ReportsRepository {
  create(input: CreateReport): Promise<{ report: StoredReport; created: boolean }>;
  /** Oldest first: whoever waited longest is looked at first. */
  list(status: ReportStatus | undefined, limit: number): Promise<StoredReport[]>;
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
  async list(status: ReportStatus | undefined, limit: number) {
    return [...this.reports.values()]
      .filter((report) => !status || report.status === status)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .slice(0, limit);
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
  async list(status: ReportStatus | undefined, limit: number) {
    const values = await this.model
      .find(status ? { status } : {})
      .sort({ createdAt: 1 })
      .limit(limit)
      .lean()
      .exec();
    return values.map(toStored);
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
        { new: true },
      )
      .lean()
      .exec();
    return value ? toStored(value) : undefined;
  }
}
