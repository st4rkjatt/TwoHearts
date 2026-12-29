import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsHexColor,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

import { DRAWING_REACTIONS, ONE_EMOJI, type DrawingReaction } from './drawing-extras';
import type {
  DrawingDeliveryChannel,
  DrawingDismissSource,
  DrawingOpenSource,
  DrawingOverlayOutcome,
} from './drawing.schema';

export const DELIVERY_CHANNELS = ['socket', 'fcm', 'history_sync'] as const;
export const OVERLAY_OUTCOMES = [
  'shown',
  'hidden_keyguard',
  'blocked_permission',
  'blocked_os',
  'not_attempted',
] as const;
export const OPEN_SOURCES = ['overlay', 'notification', 'pending_list', 'history'] as const;
export const DISMISS_SOURCES = ['overlay', 'notification'] as const;

/** A ready card has up to 60 lines of its own. The lock screen's ink (wallpaper-ink.ts) holds this many. */
export const MAX_STROKES = 200;

export class DrawingPointDto {
  @IsNumber() @Min(0) @Max(1) x!: number;
  @IsNumber() @Min(0) @Max(1) y!: number;
}

export class DrawingStrokeDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(800)
  @ValidateNested({ each: true })
  @Type(() => DrawingPointDto)
  points!: DrawingPointDto[];
  @IsHexColor() color!: string;
  @IsNumber() @Min(1) @Max(32) width!: number;
  @IsOptional() @IsBoolean() eraser?: boolean;
  /** A sticker at the first point, as large as the width says. */
  @IsOptional() @IsString() @Matches(ONE_EMOJI) emoji?: string;
}

export class CreateDrawingDto {
  @IsString() @MinLength(1) @MaxLength(80) title!: string;
  @IsHexColor() backgroundColor!: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_STROKES)
  @ValidateNested({ each: true })
  @Type(() => DrawingStrokeDto)
  strokes!: DrawingStrokeDto[];
  @IsString() @Matches(/^[A-Za-z0-9_-]{16,64}$/) clientDrawingId!: string;
  /** Never on the lock screen. */
  @IsOptional() @IsBoolean() appOnly?: boolean;
}

export class ReactToDrawingDto {
  /** Left out: the reaction is taken back. */
  @IsOptional() @IsIn(DRAWING_REACTIONS) emoji?: DrawingReaction;
}

export class ListDrawingsDto {
  @IsOptional() @Type(() => Number) @IsNumber() @Min(1) @Max(50) limit?: number;
}

export class MarkDrawingDeliveredDto {
  @IsOptional() @IsIn(DELIVERY_CHANNELS) channel?: DrawingDeliveryChannel;
  @IsOptional() @IsIn(OVERLAY_OUTCOMES) overlayOutcome?: DrawingOverlayOutcome;
}

export class MarkDrawingOpenedDto {
  @IsOptional() @IsIn(OPEN_SOURCES) source?: DrawingOpenSource;
}

export class MarkDrawingDismissedDto {
  @IsOptional() @IsIn(DISMISS_SOURCES) source?: DrawingDismissSource;
  @IsOptional() @IsIn(OVERLAY_OUTCOMES) overlayOutcome?: DrawingOverlayOutcome;
}
