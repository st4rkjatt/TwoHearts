import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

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
}

export class ListMessagesDto {
  @IsOptional() @IsString() @MaxLength(100) before?: string;
  @IsOptional() @IsIn(['chat', 'love-note']) kind?: 'chat' | 'love-note';
}

export class SetReactionDto {
  @IsOptional() @IsIn(['❤️', '😂', '🥰', '✨', '👍', '😢']) emoji?: string;
}
