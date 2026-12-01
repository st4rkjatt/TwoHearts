import { type LivingRoomId } from './rooms';
import { type AvatarLook } from './wardrobe';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { randomUUID } from 'node:crypto';

import { User, UserDocument } from './user.schema';

export const USERS_REPOSITORY = Symbol('USERS_REPOSITORY');

export interface StoredUser {
  id: string;
  email: string;
  passwordHash: string;
  displayName: string;
  city: string;
  avatarLook?: AvatarLook;
  livingRoomId?: LivingRoomId;
  dateOfBirth?: string;
  relationshipStartDate?: string;
  mood?: string;
  shareMood?: boolean;
  lastSeenAt?: Date;
  shareLastSeen?: boolean;
  profilePhotoId?: string;
  coupleId?: string;
  refreshTokenHash?: string;
  refreshTokenExpiresAt?: Date;
  passwordResetTokenHash?: string;
  passwordResetExpiresAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateStoredUser {
  email: string;
  passwordHash: string;
  displayName: string;
  city: string;
  avatarLook?: AvatarLook;
  dateOfBirth?: string;
  relationshipStartDate?: string;
  mood?: string;
  shareMood?: boolean;
}

export interface UpdateStoredUser {
  displayName?: string;
  city?: string;
  avatarLook?: AvatarLook;
  livingRoomId?: LivingRoomId;
  dateOfBirth?: string;
  relationshipStartDate?: string;
  mood?: string;
  shareMood?: boolean;
  lastSeenAt?: Date;
  shareLastSeen?: boolean;
  profilePhotoId?: string;
  coupleId?: string;
  refreshTokenHash?: string;
  refreshTokenExpiresAt?: Date;
  passwordResetTokenHash?: string;
  passwordResetExpiresAt?: Date;
  passwordHash?: string;
}

export interface UsersRepository {
  findByEmail(email: string): Promise<StoredUser | undefined>;
  findById(id: string): Promise<StoredUser | undefined>;
  findByResetTokenHash(tokenHash: string): Promise<StoredUser | undefined>;
  create(input: CreateStoredUser): Promise<StoredUser>;
  updateById(id: string, input: UpdateStoredUser): Promise<StoredUser | undefined>;
}

function toStoredUser(value: UserDocument | Record<string, unknown>): StoredUser {
  const raw = value as UserDocument & Record<string, unknown>;
  const id = raw._id?.toString() ?? String(raw.id);
  return {
    id,
    email: String(raw.email),
    passwordHash: String(raw.passwordHash),
    displayName: String(raw.displayName),
    city: String(raw.city),
    ...(raw.avatarLook ? { avatarLook: raw.avatarLook } : {}),
    ...(raw.livingRoomId ? { livingRoomId: raw.livingRoomId } : {}),
    ...(raw.dateOfBirth ? { dateOfBirth: String(raw.dateOfBirth) } : {}),
    ...(raw.relationshipStartDate
      ? { relationshipStartDate: String(raw.relationshipStartDate) }
      : {}),
    ...(raw.mood ? { mood: String(raw.mood) } : {}),
    shareMood: raw.shareMood === true,
    ...(raw.lastSeenAt instanceof Date ? { lastSeenAt: raw.lastSeenAt } : {}),
    shareLastSeen: raw.shareLastSeen !== false,
    ...(raw.profilePhotoId ? { profilePhotoId: String(raw.profilePhotoId) } : {}),
    ...(raw.coupleId ? { coupleId: String(raw.coupleId) } : {}),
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

  async findById(id: string): Promise<StoredUser | undefined> {
    return this.users.get(id);
  }

  async findByResetTokenHash(tokenHash: string): Promise<StoredUser | undefined> {
    return [...this.users.values()].find((user) => user.passwordResetTokenHash === tokenHash);
  }

  async create(input: CreateStoredUser): Promise<StoredUser> {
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
        '+passwordHash +refreshTokenHash +refreshTokenExpiresAt +passwordResetTokenHash +passwordResetExpiresAt +coupleId',
      )
      .lean()
      .exec();
    return value ? toStoredUser(value) : undefined;
  }

  async findById(id: string): Promise<StoredUser | undefined> {
    const value = await this.model
      .findById(id)
      .select(
        '+passwordHash +refreshTokenHash +refreshTokenExpiresAt +passwordResetTokenHash +passwordResetExpiresAt +coupleId',
      )
      .lean()
      .exec();
    return value ? toStoredUser(value) : undefined;
  }

  async findByResetTokenHash(tokenHash: string): Promise<StoredUser | undefined> {
    const value = await this.model
      .findOne({ passwordResetTokenHash: tokenHash })
      .select(
        '+passwordHash +refreshTokenHash +refreshTokenExpiresAt +passwordResetTokenHash +passwordResetExpiresAt +coupleId',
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
        '+passwordHash +refreshTokenHash +refreshTokenExpiresAt +passwordResetTokenHash +passwordResetExpiresAt +coupleId',
      )
      .lean()
      .exec();
    return value ? toStoredUser(value) : undefined;
  }
}
