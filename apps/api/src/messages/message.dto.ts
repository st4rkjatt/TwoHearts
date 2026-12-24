import { Transform } from 'class-transformer';
import {
  IsIn,
  IsISO8601,
  IsNumberString,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

import { MAX_SEALED, PUBLIC_KEY, SEALED } from './chat-keys';

export class SendMessageDto {
  @IsIn(['chat', 'love-note']) kind!: 'chat' | 'love-note';
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  content!: string;
  @IsString() @Matches(/^[A-Za-z0-9_-]{16,64}$/) clientMessageId!: string;
  /** The couple it was written for, so a late retry cannot reach a later partner. */
  @IsOptional() @IsString() @MinLength(1) @MaxLength(64) coupleId?: string;
  /** With it the content is only what an older app shows. */
  @IsOptional() @IsString() @MaxLength(MAX_SEALED) @Matches(SEALED) sealed?: string;
}

export class SetChatKeyDto {
  @IsString() @Matches(PUBLIC_KEY) publicKey!: string;
}

export class ListMessagesDto {
  @IsOptional() @IsString() @MaxLength(100) before?: string;
  @IsOptional() @IsIn(['chat', 'love-note']) kind?: 'chat' | 'love-note';
  /** The `now` of an earlier answer: also answers what was edited or removed since. */
  @IsOptional() @IsISO8601() @MaxLength(40) since?: string;
}

export class EditMessageDto {
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  content!: string;
  @IsOptional() @IsString() @MaxLength(MAX_SEALED) @Matches(SEALED) sealed?: string;
}

export class SearchMessagesDto {
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  q!: string;
}

export class SendFileDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{16,64}$/) clientMessageId!: string;
  @IsOptional() @IsString() @MaxLength(64) coupleId?: string;
  @IsIn(['voice', 'image', 'file']) type!: 'voice' | 'image' | 'file';
  @IsOptional() @IsString() @MaxLength(200) name?: string;
  @IsOptional() @IsNumberString() @MaxLength(6) seconds?: string;
  /** What the file is and the key it was closed with. */
  @IsOptional() @IsString() @MaxLength(MAX_SEALED) @Matches(SEALED) sealed?: string;
}

export type RemoveScope = 'me' | 'both';

export class DeleteMessageDto {
  @IsIn(['me', 'both']) scope!: RemoveScope;
}

export class ClearMessagesDto {
  @IsIn(['me', 'both']) scope!: RemoveScope;
  /** When the last message to go was written: anything newer stays. */
  @IsISO8601() @MaxLength(40) upTo!: string;
}

export class SeenMessagesDto {
  /** When the last message that was on the screen was written. */
  @IsISO8601() @MaxLength(40) upTo!: string;
}

export class SetReactionDto {
  @IsOptional() @IsIn(['❤️', '😂', '🥰', '✨', '👍', '😢']) emoji?: string;
}
