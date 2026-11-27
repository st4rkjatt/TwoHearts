import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class ConnectPartnerDto {
  @IsString()
  @Matches(/^\d{6}$/, { message: 'pairingCode must be exactly six digits' })
  pairingCode!: string;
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
