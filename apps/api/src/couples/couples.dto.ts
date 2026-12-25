import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

import { normalizeInviteCode, normalizeLegacyCode } from './invite-code';

export class ConnectPartnerDto {
  @Transform(({ value }) => (typeof value === 'string' ? normalizeLegacyCode(value) : value))
  @IsString()
  @Matches(/^\d{6}$/, { message: 'pairingCode must be exactly six digits' })
  pairingCode!: string;
}

export class InviteLookupDto {
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? normalizeInviteCode(value) : value))
  @IsString()
  @MaxLength(32)
  code?: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(160)
  token?: string;

  @IsOptional()
  @IsIn(['code', 'link', 'qr'])
  source?: 'code' | 'link' | 'qr';
}

export class InviteDecisionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  requesterUserId!: string;

  @IsOptional()
  @IsBoolean()
  burnInvite?: boolean;
}

export class SendInteractionDto {
  @IsIn(['flower', 'hug', 'makeup'])
  kind!: 'flower' | 'hug' | 'makeup';

  @IsOptional()
  @IsString()
  @MaxLength(120)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  message?: string;
}
