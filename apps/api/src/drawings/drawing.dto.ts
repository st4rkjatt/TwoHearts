import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsHexColor,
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
