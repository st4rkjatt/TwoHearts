import { type LivingRoomId } from './rooms';
import { type AvatarLook } from './wardrobe';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';

import {
  CreateStoredUser,
  StoredUser,
  USERS_REPOSITORY,
  UpdateStoredUser,
  UsersRepository,
} from './users.repository';

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  city: string;
  dateOfBirth?: string;
  relationshipStartDate?: string;
  mood?: string;
  shareMood: boolean;
  shareLastSeen: boolean;
  avatarLook?: AvatarLook;
  livingRoomId?: LivingRoomId;
  profilePhotoId?: string;
  coupleId?: string;
  createdAt: string;
  updatedAt: string;
}

@Injectable()
export class UsersService {
  constructor(@Inject(USERS_REPOSITORY) private readonly repository: UsersRepository) {}

  normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }

  async create(input: CreateStoredUser): Promise<StoredUser> {
    const email = this.normalizeEmail(input.email);
    if (await this.repository.findByEmail(email)) {
      throw new ConflictException('An account with this email already exists');
    }
    return this.repository.create({ ...input, email });
  }

  async findByEmail(email: string): Promise<StoredUser | undefined> {
    return this.repository.findByEmail(this.normalizeEmail(email));
  }

  async findById(id: string): Promise<StoredUser> {
    const user = await this.repository.findById(id);
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  async updateById(id: string, input: UpdateStoredUser): Promise<StoredUser> {
    const user = await this.repository.updateById(id, input);
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  toPublicUser(user: StoredUser): PublicUser {
    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      city: user.city,
      ...(user.avatarLook ? { avatarLook: user.avatarLook } : {}),
      ...(user.livingRoomId ? { livingRoomId: user.livingRoomId } : {}),
      ...(user.dateOfBirth ? { dateOfBirth: user.dateOfBirth } : {}),
      ...(user.relationshipStartDate ? { relationshipStartDate: user.relationshipStartDate } : {}),
      ...(user.mood ? { mood: user.mood } : {}),
      shareMood: user.shareMood === true,
      shareLastSeen: user.shareLastSeen !== false,
      ...(user.profilePhotoId ? { profilePhotoId: user.profilePhotoId } : {}),
      createdAt: user.createdAt.toISOString(),
      updatedAt: user.updatedAt.toISOString(),
    };
  }
}
