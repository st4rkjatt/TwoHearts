import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

import type { AppNotificationFilter } from './app-notification.schema';
import { ALERT_KINDS, type AlertKind } from './push-alerts';

export class ListNotificationsDto {
  @IsOptional() @Type(() => Number) @IsNumber() @Min(1) @Max(50) limit?: number;
  @IsOptional()
  @IsIn(['all', 'unread', 'drawing', 'notes', 'moods', 'partner'])
  filter?: AppNotificationFilter;
  @IsOptional() @IsString() @MaxLength(64) before?: string;
  /** One row for the chat in place of one per message. */
  @IsOptional() @IsIn(['1']) grouped?: '1';
}

export class ChatGroupDto {
  @IsString() @MinLength(1) @MaxLength(64) coupleId!: string;
  /** The time of the newest message the row stood for: anything later stays as it is. */
  @IsISO8601() @MaxLength(40) upTo!: string;
}

export class RemoveChatGroupDto extends ChatGroupDto {
  @IsIn(['read', 'unread']) state!: 'read' | 'unread';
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

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(ALERT_KINDS.length)
  @IsIn(ALERT_KINDS, { each: true })
  mutedKinds?: AlertKind[];

  /** Minutes after midnight on the phone's own clock. */
  @IsOptional() @IsInt() @Min(0) @Max(1439) quietFrom?: number;
  @IsOptional() @IsInt() @Min(0) @Max(1439) quietTo?: number;

  @IsOptional() @IsString() @MaxLength(64) timeZone?: string;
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
