import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

import type { AppNotificationFilter } from './app-notification.schema';

export class ListNotificationsDto {
  @IsOptional() @Type(() => Number) @IsNumber() @Min(1) @Max(50) limit?: number;
  @IsOptional()
  @IsIn(['all', 'unread', 'drawing', 'notes', 'moods', 'partner'])
  filter?: AppNotificationFilter;
  @IsOptional() @IsString() @MaxLength(64) before?: string;
}

export class RegisterNotificationDeviceDto {
  @IsString()
  @Length(20, 4096)
  token!: string;

  @IsString()
  @Length(16, 64)
  @Matches(/^[a-zA-Z0-9-]+$/)
  installationId!: string;

  @IsBoolean()
  overlayOptIn!: boolean;

  @IsBoolean()
  notificationOptIn!: boolean;

  @IsOptional() @IsBoolean() wallpaperOptIn?: boolean;

  @IsBoolean()
  notificationsEnabled!: boolean;

  @IsOptional()
  @IsString()
  @Length(24, 128)
  overlayActionSecret?: string;
}

export class OverlayHugDto {
  @IsString()
  @Length(16, 64)
  @Matches(/^[a-zA-Z0-9-]+$/)
  installationId!: string;

  @IsString()
  @Length(24, 128)
  overlayActionSecret!: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  eventId?: string;
}

export class RemoveNotificationDeviceDto {
  @IsString()
  @Length(20, 4096)
  token!: string;

  @IsString()
  @MaxLength(64)
  @Matches(/^[a-zA-Z0-9-]+$/)
  installationId!: string;
}
