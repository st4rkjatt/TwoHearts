import { IsString, Matches } from 'class-validator';

export class ConnectPartnerDto {
  @IsString()
  @Matches(/^\d{6}$/, { message: 'pairingCode must be exactly six digits' })
  pairingCode!: string;
}
