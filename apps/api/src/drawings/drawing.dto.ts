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
}

export class CreateDrawingDto {
  @IsString() @MinLength(1) @MaxLength(80) title!: string;
  @IsHexColor() backgroundColor!: string;
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => DrawingStrokeDto)
  strokes!: DrawingStrokeDto[];
  @IsString() @Matches(/^[A-Za-z0-9_-]{16,64}$/) clientDrawingId!: string;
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
