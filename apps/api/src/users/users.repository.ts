import type { StageCharacterId } from './stage-character';
import { type LivingRoomId } from './rooms';
import { type AvatarLook } from './wardrobe';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { isValidObjectId, Model, type QueryFilter } from 'mongoose';
import { randomUUID } from 'node:crypto';

import { byDay, countByDay, type DayCount, perIndiaDay } from '../common/india-days';
import {
  containing,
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
import { isBanned, isSuspended } from './suspension';
import { User, UserDocument } from './user.schema';

export function isDuplicateUser(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

export const USERS_REPOSITORY = Symbol('USERS_REPOSITORY');

export interface StoredUser {
  id: string;
  email: string;
  passwordHash?: string;
  firebaseUid?: string;
  displayName: string;
  city: string;
  sex?: 'Male' | 'Female';
  avatarLook?: AvatarLook;
  characterId?: StageCharacterId;
  outfitId?: string;
  livingRoomId?: LivingRoomId;
  dateOfBirth?: string;
  age?: number | null;
  relationshipStartDate?: string;
  mood?: string;
  shareMood?: boolean;
  lastSeenAt?: Date;
  shareLastSeen?: boolean;
  profilePhotoId?: string;
  profilePhotoUrl?: string;
  coupleId?: string;
  switchedOffAt?: Date;
  suspendedAt?: Date;
  suspendedUntil?: Date;
  suspensionReason?: string;
  /** Which wording of the terms they agreed to, and when. */
  termsVersion?: string;
  termsAcceptedAt?: Date;
  refreshTokenHash?: string;
  refreshTokenExpiresAt?: Date;
  passwordResetTokenHash?: string;
  passwordResetExpiresAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateStoredUser {
  email: string;
  passwordHash?: string;
  firebaseUid?: string;
  displayName: string;
  city: string;
  sex?: 'Male' | 'Female';
  avatarLook?: AvatarLook;
  characterId?: StageCharacterId;
  outfitId?: string;
  dateOfBirth?: string;
  age?: number | null;
  relationshipStartDate?: string;
  mood?: string;
  shareMood?: boolean;
  termsVersion?: string;
  termsAcceptedAt?: Date;
}

export interface UpdateStoredUser {
  displayName?: string;
  city?: string;
  sex?: 'Male' | 'Female';
  avatarLook?: AvatarLook;
  characterId?: StageCharacterId;
  outfitId?: string;
  livingRoomId?: LivingRoomId;
  dateOfBirth?: string;
  age?: number | null;
  relationshipStartDate?: string;
  mood?: string;
  shareMood?: boolean;
  lastSeenAt?: Date;
  shareLastSeen?: boolean;
  profilePhotoId?: string;
  profilePhotoUrl?: string;
  coupleId?: string;
  switchedOffAt?: Date;
  suspendedAt?: Date;
  suspendedUntil?: Date;
  suspensionReason?: string;
  /** Which wording of the terms they agreed to, and when. */
  termsVersion?: string;
  termsAcceptedAt?: Date;
  refreshTokenHash?: string;
  refreshTokenExpiresAt?: Date;
  passwordResetTokenHash?: string;
  passwordResetExpiresAt?: Date;
  passwordHash?: string;
}

/** For the team's list of people. The text is a part of the name or the email, or a whole id. */
export interface UserSearch extends PageQuery {
  /** Only out of these. */
  ids?: string[];
  /** Suspended has an end and banned has none; kept out is either of them. */
  state?: 'suspended' | 'banned' | 'kept-out' | 'switched-off';
  /** Joined in the last so many days. */
  joined?: Span;
  /** In the app in the last so many days, or not once in the last 30. */
  active?: Span | 'away';
}
const FEW = 1000;
const LISTED = [
  'email',
  'displayName',
  'createdAt',
  'lastSeenAt',
  'switchedOffAt',
  'suspendedAt',
  'suspendedUntil',
] as const;
export type ListedUser = Pick<StoredUser, 'id' | (typeof LISTED)[number]>;

export type Reachable = { before?: string; limit: number; joined?: { from: Date; to: Date } };

export interface UsersRepository {
  /** The newest first. */
  search(query: UserSearch, now: Date): Promise<Page<ListedUser>>;
  /** At most `limit` people whose name or email has this text in it. */
  idsMatching(text: string, limit: number): Promise<string[]>;
  /** Who can sign in, the newest first: `limit` people after `before`. */
  reachable(query: Reachable, now: Date): Promise<string[]>;
  /** Of those who still have an account. */
  namesOf(ids: string[]): Promise<Map<string, string>>;
  count(since?: { joined?: Date; seen?: Date }): Promise<number>;
  /** How many accounts were made on each day in India since then. Days without any are missing. */
  joinedByDay(from: Date): Promise<Map<string, number>>;
  /** Writes down when someone was there last, and tells what was written before. */
  seen(id: string, at: Date): Promise<Date | undefined>;
  findByEmail(email: string): Promise<StoredUser | undefined>;
  findByFirebaseUid(uid: string): Promise<StoredUser | undefined>;
  linkFirebaseUid(id: string, uid: string, passwordHash: string): Promise<StoredUser | undefined>;
  findById(id: string): Promise<StoredUser | undefined>;
  findByResetTokenHash(tokenHash: string): Promise<StoredUser | undefined>;
  /** Sets the new password and uses the link up in one step, ending every session. */
  useResetToken(
    tokenHash: string,
    passwordHash: string,
    now: Date,
  ): Promise<StoredUser | undefined>;
  create(input: CreateStoredUser): Promise<StoredUser>;
  updateById(id: string, input: UpdateStoredUser): Promise<StoredUser | undefined>;
}

const ENDED_SESSION = {
  passwordResetTokenHash: undefined,
  passwordResetExpiresAt: undefined,
  refreshTokenHash: undefined,
  refreshTokenExpiresAt: undefined,
} as const;

function toStoredUser(value: User | Record<string, unknown>): StoredUser {
  const raw = value as UserDocument & Record<string, unknown>;
  const id = raw._id?.toString() ?? String(raw.id);
  return {
    id,
    email: String(raw.email),
    ...(raw.passwordHash ? { passwordHash: raw.passwordHash } : {}),
    ...(raw.firebaseUid ? { firebaseUid: raw.firebaseUid } : {}),
    displayName: String(raw.displayName),
    city: raw.city ?? '',
    ...(raw.sex ? { sex: raw.sex } : {}),
    ...(raw.avatarLook ? { avatarLook: raw.avatarLook } : {}),
    ...(raw.characterId ? { characterId: raw.characterId } : {}),
    ...(raw.outfitId ? { outfitId: String(raw.outfitId) } : {}),
    ...(raw.livingRoomId ? { livingRoomId: raw.livingRoomId } : {}),
    ...(raw.dateOfBirth ? { dateOfBirth: String(raw.dateOfBirth) } : {}),
    ...(raw.age !== undefined ? { age: raw.age } : {}),
    ...(raw.relationshipStartDate
      ? { relationshipStartDate: String(raw.relationshipStartDate) }
      : {}),
    ...(raw.mood ? { mood: String(raw.mood) } : {}),
    shareMood: raw.shareMood === true,
    ...(raw.lastSeenAt instanceof Date ? { lastSeenAt: raw.lastSeenAt } : {}),
    shareLastSeen: raw.shareLastSeen !== false,
    ...(raw.profilePhotoId ? { profilePhotoId: String(raw.profilePhotoId) } : {}),
    ...(raw.profilePhotoUrl ? { profilePhotoUrl: raw.profilePhotoUrl } : {}),
    ...(raw.coupleId ? { coupleId: String(raw.coupleId) } : {}),
    ...(raw.switchedOffAt instanceof Date ? { switchedOffAt: raw.switchedOffAt } : {}),
    ...(raw.suspendedAt instanceof Date ? { suspendedAt: raw.suspendedAt } : {}),
    ...(raw.suspendedUntil instanceof Date ? { suspendedUntil: raw.suspendedUntil } : {}),
    ...(raw.suspensionReason ? { suspensionReason: String(raw.suspensionReason) } : {}),
    ...(raw.termsVersion ? { termsVersion: String(raw.termsVersion) } : {}),
    ...(raw.termsAcceptedAt instanceof Date ? { termsAcceptedAt: raw.termsAcceptedAt } : {}),
    ...(raw.refreshTokenHash ? { refreshTokenHash: String(raw.refreshTokenHash) } : {}),
    ...(raw.refreshTokenExpiresAt instanceof Date
      ? { refreshTokenExpiresAt: raw.refreshTokenExpiresAt }
      : {}),
    ...(raw.passwordResetTokenHash
      ? { passwordResetTokenHash: String(raw.passwordResetTokenHash) }
      : {}),
    ...(raw.passwordResetExpiresAt instanceof Date
      ? { passwordResetExpiresAt: raw.passwordResetExpiresAt }
      : {}),
    createdAt: raw.createdAt instanceof Date ? raw.createdAt : new Date(0),
    updatedAt: raw.updatedAt instanceof Date ? raw.updatedAt : new Date(0),
  };
}

@Injectable()
export class InMemoryUsersRepository implements UsersRepository {
  private readonly users = new Map<string, StoredUser>();

  async search({ ids, text, state, joined, active, ...page }: UserSearch, now: Date) {
    const seenSince = (days: number) => (user: StoredUser) =>
      user.lastSeenAt !== undefined && user.lastSeenAt >= daysAgo(days, +now);
    const stateIs = (wanted: UserSearch['state']) => (user: StoredUser) => {
      if (user.switchedOffAt || wanted === 'switched-off') {
        return user.switchedOffAt !== undefined && wanted === 'switched-off';
      }
      if (!isSuspended(user, now)) return false;
      return wanted === 'kept-out' || isBanned(user) === (wanted === 'banned');
    };
    const found = [...this.users.values()]
      .reverse()
      .filter(
        (user) =>
          (!ids || ids.includes(user.id)) &&
          (user.id === text || has(text, user.email, user.displayName)) &&
          (!state || stateIs(state)(user)) &&
          (!joined || user.createdAt >= daysAgo(joined, +now)) &&
          (!active || (active === 'away' ? !seenSince(30)(user) : seenSince(active)(user))),
      );
    return pageInMemory<ListedUser>(found, page, ({ id }) => id);
  }

  async reachable({ before, limit, joined }: Reachable, now: Date): Promise<string[]> {
    const all = [...this.users.values()].reverse();
    return all
      .slice(before ? all.findIndex(({ id }) => id === before) + 1 : 0)
      .filter(
        (user) =>
          !user.switchedOffAt &&
          !isSuspended(user, now) &&
          (!joined || (user.createdAt >= joined.from && user.createdAt < joined.to)),
      )
      .slice(0, limit)
      .map(({ id }) => id);
  }

  async idsMatching(text: string, limit: number): Promise<string[]> {
    return [...this.users.values()]
      .filter((user) => has(text, user.email, user.displayName))
      .slice(0, limit)
      .map(({ id }) => id);
  }

  async namesOf(ids: string[]): Promise<Map<string, string>> {
    const known = ids.flatMap((id) => this.users.get(id) ?? []);
    return new Map(known.map(({ id, displayName }) => [id, displayName]));
  }

  async seen(id: string, at: Date): Promise<Date | undefined> {
    const before = this.users.get(id)?.lastSeenAt;
    await this.updateById(id, { lastSeenAt: at });
    return before;
  }

  async joinedByDay(from: Date): Promise<Map<string, number>> {
    return countByDay(
      [...this.users.values()].map((user) => user.createdAt).filter((at) => at >= from),
    );
  }

  async count({ joined, seen }: { joined?: Date; seen?: Date } = {}): Promise<number> {
    return [...this.users.values()].filter(
      (user) =>
        (!joined || user.createdAt >= joined) &&
        (!seen || (user.lastSeenAt !== undefined && user.lastSeenAt >= seen)),
    ).length;
  }

  async findByEmail(email: string): Promise<StoredUser | undefined> {
    return [...this.users.values()].find((user) => user.email === email);
  }

  async findByFirebaseUid(uid: string): Promise<StoredUser | undefined> {
    return [...this.users.values()].find((user) => user.firebaseUid === uid);
  }

  async linkFirebaseUid(
    id: string,
    uid: string,
    passwordHash: string,
  ): Promise<StoredUser | undefined> {
    const user = this.users.get(id);
    if (
      !user ||
      user.passwordHash !== passwordHash ||
      (user.firebaseUid && user.firebaseUid !== uid)
    )
      return undefined;
    if ([...this.users.values()].some((other) => other.id !== id && other.firebaseUid === uid))
      return undefined;
    const updated = { ...user, firebaseUid: uid, updatedAt: new Date() };
    this.users.set(id, updated);
    return updated;
  }

  async findById(id: string): Promise<StoredUser | undefined> {
    return this.users.get(id);
  }

  async findByResetTokenHash(tokenHash: string): Promise<StoredUser | undefined> {
    return [...this.users.values()].find((user) => user.passwordResetTokenHash === tokenHash);
  }

  async useResetToken(tokenHash: string, passwordHash: string, now: Date) {
    const user = await this.findByResetTokenHash(tokenHash);
    if (!user?.passwordResetExpiresAt || user.passwordResetExpiresAt <= now) return undefined;
    if (user.switchedOffAt) return undefined;
    return this.updateById(user.id, { passwordHash, ...ENDED_SESSION });
  }

  async create(input: CreateStoredUser): Promise<StoredUser> {
    if (
      [...this.users.values()].some(
        (user) =>
          user.email === input.email ||
          (input.firebaseUid && user.firebaseUid === input.firebaseUid),
      )
    )
      throw Object.assign(new Error('An account already exists'), { code: 11000 });
    const now = new Date();
    const user: StoredUser = { id: randomUUID(), ...input, createdAt: now, updatedAt: now };
    this.users.set(user.id, user);
    return user;
  }

  async updateById(id: string, input: UpdateStoredUser): Promise<StoredUser | undefined> {
    const current = this.users.get(id);
    if (!current) return undefined;
    const updated = { ...current, ...input, updatedAt: new Date() };
    this.users.set(id, updated);
    return updated;
  }
}

@Injectable()
export class MongoUsersRepository implements UsersRepository {
  constructor(@InjectModel(User.name, 'DATABASE_CONNECTION') private readonly model: Model<User>) {}

  async search(
    { ids: only, text, state, joined, active, before, total }: UserSearch,
    now: Date,
  ): Promise<Page<ListedUser>> {
    const all: QueryFilter<User>[] = only ? [{ _id: { $in: only } }] : [];
    if (text) {
      const ids = await this.idsMatching(text, FEW + 1);
      if (isValidObjectId(text)) ids.push(text);
      // Few: only those are read. Many: the newest of them are found on the first steps through all.
      all.push(ids.length > FEW ? { $or: this.named(text) } : { _id: { $in: ids } });
    }
    if (state === 'switched-off') all.push({ switchedOffAt: { $exists: true } });
    else if (state) {
      const forGood = { suspendedUntil: { $exists: false } };
      const forNow = { suspendedUntil: { $gt: now } };
      all.push(
        { suspendedAt: { $exists: true }, switchedOffAt: { $exists: false } },
        { banned: forGood, suspended: forNow, 'kept-out': { $or: [forGood, forNow] } }[state],
      );
    }
    if (joined) all.push(createdSince(daysAgo(joined, +now)));
    if (active === 'away') all.push({ lastSeenAt: { $not: { $gte: daysAgo(30, +now) } } });
    else if (active) all.push({ lastSeenAt: { $gte: daysAgo(active, +now) } });
    const wanted = all.length > 0 ? { $and: all } : {};
    const [values, count] = await Promise.all([
      this.model
        .find(olderThan(wanted, before))
        .sort({ _id: -1 })
        .limit(PAGE + 1)
        .select(LISTED.join(' '))
        .lean()
        .exec(),
      total ? countOf(this.model, wanted) : undefined,
    ]);
    return toPage<ListedUser>(values.map(toStoredUser), ({ id }) => id, count);
  }

  async reachable({ before, limit, joined }: Reachable, now: Date): Promise<string[]> {
    const keptOut = {
      suspendedAt: { $exists: true },
      $or: [{ suspendedUntil: { $exists: false } }, { suspendedUntil: { $gt: now } }],
    };
    const wanted: QueryFilter<User> = {
      switchedOffAt: { $exists: false },
      $nor: [keptOut],
      ...(joined ? { createdAt: { $gte: joined.from, $lt: joined.to } } : {}),
      // An id begins with the second it was made in, so only these accounts are gone through.
      ...(joined ? createdSince(joined.from) : {}),
    };
    const values = await this.model
      .find(olderThan(wanted, before))
      .sort({ _id: -1 })
      .limit(limit)
      .select('_id')
      .lean()
      .exec();
    return values.map(({ _id }) => _id.toString());
  }

  /** Each half goes through its own index, so only the accounts that match are read. */
  private named(text: string): QueryFilter<User>[] {
    return [{ email: containing(text) }, { displayName: containing(text) }];
  }

  async idsMatching(text: string, limit: number): Promise<string[]> {
    const values = await this.model
      .find({ $or: this.named(text) })
      .limit(limit)
      .select('_id')
      .lean()
      .exec();
    return values.map(({ _id }) => _id.toString());
  }

  async namesOf(ids: string[]): Promise<Map<string, string>> {
    const values = await this.model
      .find({ _id: { $in: ids.filter((id) => isValidObjectId(id)) } })
      .select('displayName')
      .lean()
      .exec();
    return new Map(values.map(({ _id, displayName }) => [_id.toString(), displayName]));
  }

  /** Only out of the index of the ids: no account is read for it. */
  async joinedByDay(from: Date): Promise<Map<string, number>> {
    return byDay(
      await this.model
        .aggregate<DayCount>([{ $match: createdSince(from) }, perIndiaDay({ $toDate: '$_id' })])
        .exec(),
    );
  }

  count({ joined, seen }: { joined?: Date; seen?: Date } = {}): Promise<number> {
    // Everybody: known without going through them.
    if (!joined && !seen) return this.model.estimatedDocumentCount().exec();
    return this.model
      .countDocuments({
        ...(joined ? createdSince(joined) : {}),
        ...(seen ? { lastSeenAt: { $gte: seen } } : {}),
      })
      .exec();
  }

  async seen(id: string, at: Date): Promise<Date | undefined> {
    const value = await this.model
      .findByIdAndUpdate(id, { $set: { lastSeenAt: at } }, { returnDocument: 'before' })
      .select('lastSeenAt')
      .lean()
      .exec();
    return value?.lastSeenAt;
  }

  async findByEmail(email: string): Promise<StoredUser | undefined> {
    const value = await this.model
      .findOne({ email })
      .select(
        '+firebaseUid +passwordHash +refreshTokenHash +refreshTokenExpiresAt +passwordResetTokenHash +passwordResetExpiresAt +coupleId',
      )
      .lean()
      .exec();
    return value ? toStoredUser(value) : undefined;
  }

  async findByFirebaseUid(uid: string): Promise<StoredUser | undefined> {
    const value = await this.model
      .findOne({ firebaseUid: uid })
      .select('+firebaseUid')
      .lean()
      .exec();
    return value ? toStoredUser(value) : undefined;
  }

  async linkFirebaseUid(
    id: string,
    uid: string,
    passwordHash: string,
  ): Promise<StoredUser | undefined> {
    try {
      const value = await this.model
        .findOneAndUpdate(
          {
            _id: id,
            passwordHash,
            $or: [{ firebaseUid: { $exists: false } }, { firebaseUid: uid }],
          },
          { $set: { firebaseUid: uid } },
          { returnDocument: 'after' },
        )
        .select('+firebaseUid')
        .lean()
        .exec();
      return value ? toStoredUser(value) : undefined;
    } catch (error) {
      if (isDuplicateUser(error)) return undefined;
      throw error;
    }
  }

  async findById(id: string): Promise<StoredUser | undefined> {
    const value = await this.model
      .findById(id)
      .select(
        '+firebaseUid +passwordHash +refreshTokenHash +refreshTokenExpiresAt +passwordResetTokenHash +passwordResetExpiresAt +coupleId',
      )
      .lean()
      .exec();
    return value ? toStoredUser(value) : undefined;
  }

  async findByResetTokenHash(tokenHash: string): Promise<StoredUser | undefined> {
    const value = await this.model
      .findOne({ passwordResetTokenHash: tokenHash })
      .select(
        '+firebaseUid +passwordHash +refreshTokenHash +refreshTokenExpiresAt +passwordResetTokenHash +passwordResetExpiresAt +coupleId',
      )
      .lean()
      .exec();
    return value ? toStoredUser(value) : undefined;
  }

  async useResetToken(tokenHash: string, passwordHash: string, now: Date) {
    const value = await this.model
      .findOneAndUpdate(
        {
          passwordResetTokenHash: tokenHash,
          passwordResetExpiresAt: { $gt: now },
          switchedOffAt: { $exists: false },
        },
        {
          $set: { passwordHash },
          $unset: Object.fromEntries(Object.keys(ENDED_SESSION).map((key) => [key, 1])),
        },
        { returnDocument: 'after' },
      )
      .lean()
      .exec();
    return value ? toStoredUser(value) : undefined;
  }

  async create(input: CreateStoredUser): Promise<StoredUser> {
    const created = await this.model.create(input);
    return toStoredUser(created);
  }

  async updateById(id: string, input: UpdateStoredUser): Promise<StoredUser | undefined> {
    const set: Record<string, unknown> = {};
    const unset: Record<string, number> = {};
    for (const [key, value] of Object.entries(input)) {
      if (value === undefined) unset[key] = 1;
      else set[key] = value;
    }
    if (Object.keys(set).length === 0 && Object.keys(unset).length === 0) {
      return this.findById(id);
    }
    const update =
      Object.keys(unset).length > 0
        ? { ...(Object.keys(set).length > 0 ? { $set: set } : {}), $unset: unset }
        : { $set: set };
    const value = await this.model
      .findByIdAndUpdate(id, update, { returnDocument: 'after' })
      .select(
        '+firebaseUid +passwordHash +refreshTokenHash +refreshTokenExpiresAt +passwordResetTokenHash +passwordResetExpiresAt +coupleId',
      )
      .lean()
      .exec();
    return value ? toStoredUser(value) : undefined;
  }
}
