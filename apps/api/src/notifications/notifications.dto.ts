import { IsBoolean, IsString, Length, Matches, MaxLength } from 'class-validator';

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

  @IsBoolean()
  notificationsEnabled!: boolean;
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
