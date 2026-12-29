import { Injectable } from '@nestjs/common';
import { InjectModel, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { isValidObjectId, Model, type QueryFilter } from 'mongoose';
import { randomUUID } from 'node:crypto';

import {
  countOf,
  createdSince,
  daysAgo,
  has,
  olderThan,
  PAGE,
  type Page,
  pageInMemory,
  type PageQuery,
  type Span,
  toPage,
} from '../common/paging';
import { ADMIN_ROLES, type AdminRole } from './admin-roles';

export const ADMIN_STORE = Symbol('ADMIN_STORE');

/** Someone of the team. Nothing to do with the accounts of the app. */
@Schema({ collection: 'admin_accounts' })
export class AdminAccount {
  @Prop({ required: true, unique: true }) email!: string;
  @Prop({ required: true, maxlength: 80 }) name!: string;
  @Prop({ type: String, required: true, enum: ADMIN_ROLES }) role!: AdminRole;
  @Prop({ required: true }) passwordHash!: string;
  @Prop({ required: true }) sealedCodeKey!: string;
  /** A code works once: later ones only. */
  @Prop({ type: Number, required: true, default: 0 }) lastCodeStep!: number;
  @Prop({ type: Date, required: true }) createdAt!: Date;
  @Prop({ type: Date }) lastSignInAt?: Date;
  /** Where they signed in from, the last ones: many wrong tries elsewhere do not keep them out here. */
  @Prop({ type: [String], default: undefined }) networks?: string[];
}

@Schema({ collection: 'admin_sessions' })
export class AdminSession {
  @Prop({ required: true, unique: true }) tokenHash!: string;
  @Prop({ required: true, index: true }) adminId!: string;
  @Prop({ type: Date, required: true }) lastUsedAt!: Date;
  @Prop({ type: Date, required: true, expires: 0 }) expiresAt!: Date;
}

/** Wrong sign-ins from one address, and until when it is blocked. */
@Schema({ collection: 'admin_door' })
export class AdminDoorAddress {
  @Prop({ type: String, required: true }) _id!: string;
  /** Since the last block. */
  @Prop({ type: Number, required: true, default: 0 }) tries!: number;
  @Prop({ type: Number, required: true, default: 0 }) blocks!: number;
  @Prop({ type: Date }) until?: Date;
  @Prop({ type: Date, required: true, expires: 0 }) expiresAt!: Date;
}
export type TakenTry = { taken: boolean; tries: number; blocks: number; until?: Date };

const NETWORKS_KEPT = 10;

export const ACTION_GROUPS = {
  door: ['sign-in-refused', 'sign-in-blocked', 'sign-in-closed'],
  team: ['signed-in', 'account-made', 'removed', 'exported'],
  people: [
    'user-suspended',
    'user-banned',
    'suspension-lifted',
    'user-signed-out',
    'reset-mail-sent',
    'user-warned',
    'note-added',
    'note-removed',
  ],
  reports: ['report-opened', 'report-moved'],
  deletions: ['deletion-added', 'account-switched-off', 'account-erased'],
  feedback: ['feedback-moved'],
  news: ['news-sent', 'news-taken-back', 'reminder-switched'],
} as const;
export type AdminAction = (typeof ACTION_GROUPS)[keyof typeof ACTION_GROUPS][number];
const ADMIN_ACTIONS: AdminAction[] = Object.values(ACTION_GROUPS).flat();

/** Who did what. There is no way to change or remove a line. A person of the app is only an id here. */
@Schema({ collection: 'admin_activity' })
export class AdminActivityLine {
  @Prop({ type: Date, required: true }) at!: Date;
  @Prop({ required: true }) by!: string;
  @Prop({ type: String, required: true, enum: ADMIN_ACTIONS }) action!: AdminAction;
  @Prop({ type: String }) userId?: string;
  @Prop({ type: String }) reportId?: string;
  @Prop({ type: String, maxlength: 200 }) detail?: string;
  @Prop({ type: Boolean }) failed?: boolean;
}

export const AdminAccountSchema = SchemaFactory.createForClass(AdminAccount);
export const AdminSessionSchema = SchemaFactory.createForClass(AdminSession);
export const AdminDoorAddressSchema = SchemaFactory.createForClass(AdminDoorAddress);
export const AdminActivitySchema = SchemaFactory.createForClass(AdminActivityLine);
AdminActivitySchema.index({ action: 1, _id: -1 });
AdminActivitySchema.index({ by: 1, _id: -1 });
AdminActivitySchema.index({ userId: 1, _id: -1 });

type Plain<T> = Omit<T, never>;
export type StoredAdmin = Plain<AdminAccount> & { id: string };
export type StoredLine = Plain<AdminActivityLine> & { id: string };

export interface LineSearch extends PageQuery {
  actions?: readonly AdminAction[];
  /** With `text`: lines about these people are found too, not only those of the team by name. */
  userIds?: string[];
  days?: Span;
}

export interface AdminStore {
  findByEmail(email: string): Promise<StoredAdmin | undefined>;
  findById(id: string): Promise<StoredAdmin | undefined>;
  list(): Promise<StoredAdmin[]>;
  /** A new one, or new ways to sign in for the one who has this email. */
  put(admin: Plain<AdminAccount>): Promise<StoredAdmin>;
  remove(id: string): Promise<void>;
  /** False when this code, or a later one, was used already. */
  takeCode(id: string, step: number, now: Date): Promise<boolean>;
  knowNetwork(id: string, network: string): Promise<void>;

  /** Counts a try from this address, unless it is blocked or has used up all of them. */
  takeTry(network: string, most: number, now: Date, forgetAt: Date): Promise<TakenTry>;
  block(network: string, until: Date): Promise<void>;
  /** Of one address, or of all. */
  forgetTries(network?: string): Promise<void>;

  addSession(session: Plain<AdminSession>): Promise<void>;
  /** Whose it is, when it is still good, and counts as being used now. */
  touchSession(tokenHash: string, now: Date, usedSince: Date): Promise<string | undefined>;
  endSession(tokenHash: string): Promise<void>;
  endSessionsOf(adminId: string): Promise<void>;

  addLine(line: Plain<AdminActivityLine>): Promise<void>;
  /** The newest first. */
  lines(query?: LineSearch): Promise<Page<StoredLine>>;
}

@Injectable()
export class InMemoryAdminStore implements AdminStore {
  private readonly admins = new Map<string, StoredAdmin>();
  private readonly sessions = new Map<string, Plain<AdminSession>>();
  private readonly log: StoredLine[] = [];
  private readonly door = new Map<string, Plain<AdminDoorAddress>>();

  async findByEmail(email: string) {
    return [...this.admins.values()].find((admin) => admin.email === email);
  }
  async findById(id: string) {
    return this.admins.get(id);
  }
  async list() {
    return [...this.admins.values()];
  }
  async put(admin: Plain<AdminAccount>) {
    const known = await this.findByEmail(admin.email);
    const stored = {
      ...known,
      ...admin,
      id: known?.id ?? randomUUID(),
      createdAt: known?.createdAt ?? admin.createdAt,
    };
    this.admins.set(stored.id, stored);
    return stored;
  }
  async remove(id: string) {
    this.admins.delete(id);
  }
  async takeCode(id: string, step: number, now: Date) {
    const known = this.admins.get(id);
    if (!known || known.lastCodeStep >= step) return false;
    this.admins.set(id, { ...known, lastCodeStep: step, lastSignInAt: now });
    return true;
  }
  async knowNetwork(id: string, network: string) {
    const known = this.admins.get(id);
    if (!known) return;
    const networks = [...(known.networks ?? []), network].slice(-NETWORKS_KEPT);
    this.admins.set(id, { ...known, networks });
  }

  async takeTry(network: string, most: number, now: Date, forgetAt: Date) {
    const found = this.door.get(network);
    const known = found && found.expiresAt > now ? found : undefined;
    const { tries = 0, blocks = 0, until } = known ?? {};
    if (tries >= most || (until && until > now)) return { taken: false, tries, blocks, until };
    const after = { _id: network, tries: tries + 1, blocks, until, expiresAt: forgetAt };
    this.door.set(network, after);
    return { taken: true, tries: after.tries, blocks };
  }
  async block(network: string, until: Date) {
    const known = this.door.get(network);
    if (known) this.door.set(network, { ...known, tries: 0, blocks: known.blocks + 1, until });
  }
  async forgetTries(network?: string) {
    if (network === undefined) this.door.clear();
    else this.door.delete(network);
  }

  async addSession(session: Plain<AdminSession>) {
    this.sessions.set(session.tokenHash, session);
  }
  async touchSession(tokenHash: string, now: Date, usedSince: Date) {
    const session = this.sessions.get(tokenHash);
    if (!session || session.expiresAt <= now || session.lastUsedAt <= usedSince) return undefined;
    this.sessions.set(tokenHash, { ...session, lastUsedAt: now });
    return session.adminId;
  }
  async endSession(tokenHash: string) {
    this.sessions.delete(tokenHash);
  }
  async endSessionsOf(adminId: string) {
    for (const [hash, session] of this.sessions) {
      if (session.adminId === adminId) this.sessions.delete(hash);
    }
  }

  async addLine(line: Plain<AdminActivityLine>) {
    this.log.unshift({ ...line, id: randomUUID() });
  }
  async lines({ text, userIds, actions, days, ...page }: LineSearch = {}) {
    const found = this.log.filter(
      ({ by, userId, action, at }) =>
        (has(text, by) || (userId && userIds?.includes(userId))) &&
        (!actions || actions.includes(action)) &&
        (!days || at >= daysAgo(days)),
    );
    return pageInMemory(found, page, ({ id }) => id);
  }
}

function withId<T extends object>(value: T & { _id?: unknown; __v?: unknown }): T & { id: string } {
  const { _id, __v, ...rest } = value;
  void __v;
  return { ...rest, id: String(_id) } as unknown as T & { id: string };
}

@Injectable()
export class MongoAdminStore implements AdminStore {
  constructor(
    @InjectModel(AdminAccount.name, 'DATABASE_CONNECTION')
    private readonly admins: Model<AdminAccount>,
    @InjectModel(AdminSession.name, 'DATABASE_CONNECTION')
    private readonly sessions: Model<AdminSession>,
    @InjectModel(AdminActivityLine.name, 'DATABASE_CONNECTION')
    private readonly log: Model<AdminActivityLine>,
    @InjectModel(AdminDoorAddress.name, 'DATABASE_CONNECTION')
    private readonly door: Model<AdminDoorAddress>,
  ) {}

  async findByEmail(email: string) {
    const value = await this.admins.findOne({ email }).lean().exec();
    return value ? withId<Plain<AdminAccount>>(value) : undefined;
  }
  async findById(id: string) {
    if (!isValidObjectId(id)) return undefined;
    const value = await this.admins.findById(id).lean().exec();
    return value ? withId<Plain<AdminAccount>>(value) : undefined;
  }
  async list() {
    const values = await this.admins.find().sort({ createdAt: 1 }).lean().exec();
    return values.map((value) => withId<Plain<AdminAccount>>(value));
  }
  async put({ email, createdAt, ...admin }: Plain<AdminAccount>) {
    const value = await this.admins
      .findOneAndUpdate(
        { email },
        { $set: admin, $setOnInsert: { createdAt } },
        { returnDocument: 'after', upsert: true },
      )
      .lean()
      .exec();
    return withId<Plain<AdminAccount>>(value);
  }
  async remove(id: string) {
    await this.admins.deleteOne({ _id: id }).exec();
  }
  async takeCode(id: string, step: number, now: Date) {
    const { modifiedCount } = await this.admins
      .updateOne(
        { _id: id, lastCodeStep: { $lt: step } },
        { $set: { lastCodeStep: step, lastSignInAt: now } },
      )
      .exec();
    return modifiedCount > 0;
  }
  async knowNetwork(id: string, network: string) {
    await this.admins
      .updateOne(
        { _id: id, networks: { $ne: network } },
        { $push: { networks: { $each: [network], $slice: -NETWORKS_KEPT } } },
      )
      .exec();
  }

  async takeTry(network: string, most: number, now: Date, forgetAt: Date): Promise<TakenTry> {
    // The database clears old ones once a minute or so; until then they count no more.
    await this.door.deleteOne({ _id: network, expiresAt: { $lte: now } }).exec();
    await this.door
      .updateOne(
        { _id: network },
        { $setOnInsert: { tries: 0, blocks: 0, expiresAt: forgetAt } },
        { upsert: true },
      )
      .exec()
      .catch((error: { code?: number }) => {
        // Two at the same moment: the other one has made it.
        if (error.code !== 11000) throw error;
      });
    const free = { $or: [{ until: { $exists: false } }, { until: { $lte: now } }] };
    const taken = await this.door
      .findOneAndUpdate(
        { _id: network, tries: { $lt: most }, ...free },
        { $inc: { tries: 1 }, $set: { expiresAt: forgetAt } },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    if (taken) return { taken: true, tries: taken.tries, blocks: taken.blocks };
    const known = await this.door.findById(network).lean().exec();
    return {
      taken: false,
      tries: known?.tries ?? 0,
      blocks: known?.blocks ?? 0,
      ...(known?.until && known.until > now ? { until: known.until } : {}),
    };
  }
  async block(network: string, until: Date) {
    await this.door
      .updateOne({ _id: network }, { $set: { tries: 0, until }, $inc: { blocks: 1 } })
      .exec();
  }
  async forgetTries(network?: string) {
    await this.door.deleteMany(network === undefined ? {} : { _id: network }).exec();
  }

  async addSession(session: Plain<AdminSession>) {
    await this.sessions.create(session);
  }
  async touchSession(tokenHash: string, now: Date, usedSince: Date) {
    const value = await this.sessions
      .findOneAndUpdate(
        { tokenHash, expiresAt: { $gt: now }, lastUsedAt: { $gt: usedSince } },
        { $set: { lastUsedAt: now } },
      )
      .lean()
      .exec();
    return value?.adminId;
  }
  async endSession(tokenHash: string) {
    await this.sessions.deleteOne({ tokenHash }).exec();
  }
  async endSessionsOf(adminId: string) {
    await this.sessions.deleteMany({ adminId }).exec();
  }

  async addLine(line: Plain<AdminActivityLine>) {
    await this.log.create(line);
  }
  async lines({ text, userIds, actions, days, before, total }: LineSearch = {}) {
    // The team is a few names, so it is them that are searched and not every line.
    const team = text ? await this.log.distinct('by').exec() : [];
    const by = team.filter((name) => has(text, name));
    const wanted: QueryFilter<AdminActivityLine> = {
      ...(text ? { $or: [{ by: { $in: by } }, { userId: { $in: userIds ?? [] } }] } : {}),
      ...(actions ? { action: { $in: actions } } : {}),
      ...(days ? createdSince(daysAgo(days)) : {}),
    };
    const [values, count] = await Promise.all([
      this.log
        .find(olderThan(wanted, before))
        .sort({ _id: -1 })
        .limit(PAGE + 1)
        .lean()
        .exec(),
      total ? countOf(this.log, wanted) : undefined,
    ]);
    return toPage(
      values.map((value) => withId<Plain<AdminActivityLine>>(value)),
      ({ id }) => id,
      count,
    );
  }
}
