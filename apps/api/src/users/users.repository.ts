import type { StageCharacterId } from './stage-character';
import { type LivingRoomId } from './rooms';
import { type AvatarLook } from './wardrobe';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { randomUUID } from 'node:crypto';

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
  /** Which wording of the terms they agreed to, and when. */
  termsVersion?: string;
  termsAcceptedAt?: Date;
  refreshTokenHash?: string;
  refreshTokenExpiresAt?: Date;
  passwordResetTokenHash?: string;
  passwordResetExpiresAt?: Date;
  passwordHash?: string;
}

export interface UsersRepository {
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

function toStoredUser(value: UserDocument | Record<string, unknown>): StoredUser {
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
          { new: true },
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
        { new: true },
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
      .findByIdAndUpdate(id, update, { new: true })
      .select(
        '+firebaseUid +passwordHash +refreshTokenHash +refreshTokenExpiresAt +passwordResetTokenHash +passwordResetExpiresAt +coupleId',
      )
      .lean()
      .exec();
    return value ? toStoredUser(value) : undefined;
  }
}
