import { type LivingRoomId } from './rooms';
import type { StageCharacterId } from './stage-character';
import { type AvatarLook } from './wardrobe';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import {
  CreateStoredUser,
  isDuplicateUser,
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
  sex?: StoredUser['sex'];
  dateOfBirth?: string;
  age?: number;
  relationshipStartDate?: string;
  mood?: string;
  shareMood: boolean;
  shareLastSeen: boolean;
  avatarLook?: AvatarLook;
  characterId?: StageCharacterId;
  outfitId?: string;
  livingRoomId?: LivingRoomId;
  profilePhotoId?: string;
  profilePhotoUrl?: string;
  coupleId?: string;
  termsVersion?: string;
  createdAt: string;
  updatedAt: string;
}

const MOST_MATCHES = 1000;

function ageFromBirthDate(dateOfBirth?: string): number | undefined {
  if (!dateOfBirth) return undefined;
  const date = dateOfBirth.slice(0, 10);
  const birth = new Date(date + 'T00:00:00Z');
  if (!Number.isFinite(birth.getTime()) || birth.toISOString().slice(0, 10) !== date)
    return undefined;
  const today = new Date().toISOString();
  const years = Number(today.slice(0, 4)) - birth.getUTCFullYear();
  const age = years - Number(today.slice(5, 10) < date.slice(5));
  return age >= 18 && age <= 80 ? age : undefined;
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
    try {
      return await this.repository.create({ ...input, email });
    } catch (error) {
      if (isDuplicateUser(error))
        throw new ConflictException('An account with this email already exists');
      throw error;
    }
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

  namesOf(ids: string[]): Promise<Map<string, string>> {
    return this.repository.namesOf([...new Set(ids)]);
  }

  /** For finding what belongs to people by their name or email; a whole id counts as itself. */
  async idsMatching(text: string): Promise<string[]> {
    const ids = await this.repository.idsMatching(text, MOST_MATCHES + 1);
    if (ids.length > MOST_MATCHES) {
      throw new BadRequestException('This fits too many people. Type more of the name or email.');
    }
    return [...ids, text];
  }

  seen(id: string, at: Date): Promise<Date | undefined> {
    return this.repository.seen(id, at);
  }

  toPublicUser(user: StoredUser): PublicUser {
    const age = user.age === undefined ? ageFromBirthDate(user.dateOfBirth) : user.age;
    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      city: user.city,
      ...(user.sex ? { sex: user.sex } : {}),
      ...(user.avatarLook ? { avatarLook: user.avatarLook } : {}),
      ...(user.characterId ? { characterId: user.characterId } : {}),
      ...(user.outfitId ? { outfitId: user.outfitId } : {}),
      ...(user.livingRoomId ? { livingRoomId: user.livingRoomId } : {}),
      ...(user.dateOfBirth ? { dateOfBirth: user.dateOfBirth } : {}),
      ...(typeof age === 'number' ? { age } : {}),
      ...(user.relationshipStartDate ? { relationshipStartDate: user.relationshipStartDate } : {}),
      ...(user.mood ? { mood: user.mood } : {}),
      shareMood: user.shareMood === true,
      shareLastSeen: user.shareLastSeen !== false,
      ...(user.profilePhotoId ? { profilePhotoId: user.profilePhotoId } : {}),
      ...(user.profilePhotoUrl ? { profilePhotoUrl: user.profilePhotoUrl } : {}),
      ...(user.termsVersion ? { termsVersion: user.termsVersion } : {}),
      createdAt: user.createdAt.toISOString(),
      updatedAt: user.updatedAt.toISOString(),
    };
  }
}
