import { livingRoomIds, type LivingRoomId } from './rooms';
import { avatarLooks, type AvatarLook } from './wardrobe';
import { Transform } from 'class-transformer';
import {
  ValidateIf,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

class WardrobeDto {
  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(avatarLooks)
  avatarLook?: AvatarLook;
}

export class UpdateProfileDto extends WardrobeDto {
  // Not IsOptional: an explicit null must be rejected, or it would clear the room.
  @ValidateIf((_object, value) => value !== undefined)
  @IsIn(livingRoomIds)
  livingRoomId?: LivingRoomId;

  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  shareLastSeen?: boolean;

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

  @IsOptional()
  @IsDateString()
  dateOfBirth?: string;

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

  @IsString()
  @MinLength(1)
  @MaxLength(80)
  @Transform(trim)
  displayName!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(80)
  @Transform(trim)
  city!: string;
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
  token!: string;

  @IsString()
  @MinLength(12)
  @MaxLength(128)
  newPassword!: string;
}
