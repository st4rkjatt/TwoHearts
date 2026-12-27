import { livingRoomIds, type LivingRoomId } from './rooms';
import { stageCharacterIds, type StageCharacterId } from './stage-character';
import { avatarLooks, type AvatarLook } from './wardrobe';
import { Transform } from 'class-transformer';
import {
  ValidateIf,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

const TERMS_VERSION = /^\d{4}-\d{2}-\d{2}$/;

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

class WardrobeDto {
  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(avatarLooks)
  avatarLook?: AvatarLook;

  /** A stage character; the controller checks the outfit and the profile's group. */
  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(stageCharacterIds)
  characterId?: StageCharacterId;

  @ValidateIf((_object, value) => value !== undefined)
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  outfitId?: string;
}

export class UpdateProfileDto extends WardrobeDto {
  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(['Male', 'Female'])
  sex?: 'Male' | 'Female';

  // Not IsOptional: an explicit null must be rejected, or it would clear the room.
  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(livingRoomIds)
  livingRoomId?: LivingRoomId;

  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  shareLastSeen?: boolean;

  /** The date on the terms they agreed to. */
  @ValidateIf((_object, value) => value !== undefined)
  @Matches(TERMS_VERSION)
  acceptedTerms?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  @Transform(trim)
  displayName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  @Transform(trim)
  city?: string;

  @IsOptional()
  @IsDateString({ strict: true })
  dateOfBirth?: string | null;

  @IsOptional()
  @IsInt()
  @Min(18)
  @Max(80)
  age?: number | null;

  @IsOptional()
  @IsDateString()
  relationshipStartDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  @Transform(trim)
  profilePhotoId?: string;
}

export class UpdateMoodDto {
  @IsOptional()
  @IsIn(['romantic', 'happy', 'loved', 'calm', 'sad', 'playful', 'angry', 'missing'])
  mood?: string;

  @IsBoolean()
  shareMood!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  @Transform(trim)
  message?: string;
}

export class SignupDto extends WardrobeDto {
  @IsEmail()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  email!: string;

  @IsString()
  @MinLength(12)
  @MaxLength(128)
  password!: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  @Transform(trim)
  displayName?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  @Transform(trim)
  city?: string;

  /** Missing from an older app. */
  @ValidateIf((_object, value) => value !== undefined)
  @Matches(TERMS_VERSION)
  acceptedTerms?: string;
}

export class LoginDto {
  @IsEmail()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  email!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;
}

export class RefreshTokenDto {
  @IsString()
  @MinLength(20)
  refreshToken!: string;
}

export class ForgotPasswordDto {
  @IsEmail()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  email!: string;
}

export class ResetPasswordDto {
  @IsString()
  @MinLength(20)
  @MaxLength(256)
  token!: string;

  @IsString()
  @MinLength(12)
  @MaxLength(128)
  newPassword!: string;
}
