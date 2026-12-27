import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

import { AdminGuard } from '../admin/admin.guard';
import { JwtAccessGuard } from '../auth/auth.guard';
import { AuthenticatedRequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import {
  REPORT_CATEGORIES,
  REPORT_STATUSES,
  type ReportCategory,
  type ReportStatus,
} from './reports.repository';
import { SafetyService } from './safety.service';

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class PersonDto {
  @IsString() @MinLength(1) @MaxLength(64) userId!: string;
}

export class PickedMessageDto {
  @IsString() @MinLength(1) @MaxLength(64) id!: string;
  /** What it says on the reporter's phone; used only where the server cannot read it itself. */
  @IsString() @MaxLength(2000) text!: string;
}

export class ReportDto extends PersonDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{16,64}$/) clientReportId!: string;
  @IsIn(REPORT_CATEGORIES) category!: ReportCategory;
  @IsOptional() @IsString() @MaxLength(1000) @Transform(trimmed) details?: string;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => PickedMessageDto)
  messages?: PickedMessageDto[];
}

export class ReviewQueryDto {
  @IsOptional() @IsIn(REPORT_STATUSES) status?: ReportStatus;
}

export class ReviewStepDto {
  @IsIn(REPORT_STATUSES) status!: ReportStatus;
  @IsOptional() @IsString() @MaxLength(1000) @Transform(trimmed) note?: string;
}

@Controller('safety')
@UseGuards(JwtAccessGuard)
export class SafetyController {
  constructor(private readonly safety: SafetyService) {}

  @Get('blocks')
  async blocked(@CurrentUser() user: AuthenticatedRequestUser) {
    return { success: true, data: await this.safety.blocked(user) };
  }

  @Post('blocks')
  @HttpCode(200)
  async block(@CurrentUser() user: AuthenticatedRequestUser, @Body() { userId }: PersonDto) {
    return { success: true, data: await this.safety.block(user, userId) };
  }

  @Delete('blocks/:userId')
  async unblock(@CurrentUser() user: AuthenticatedRequestUser, @Param() { userId }: PersonDto) {
    return { success: true, data: await this.safety.unblock(user, userId) };
  }

  @Post('reports')
  @HttpCode(200)
  async report(@CurrentUser() user: AuthenticatedRequestUser, @Body() input: ReportDto) {
    return { success: true, data: await this.safety.report(user, input) };
  }
}

/** For the owner's own admin app, as the account deletions are. */
@Controller('admin/reports')
@UseGuards(AdminGuard)
export class ReportReviewController {
  constructor(private readonly safety: SafetyService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async queue(@Query() { status }: ReviewQueryDto) {
    return { success: true, data: { reports: await this.safety.reviewQueue(status) } };
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  async one(@Param('id') id: string) {
    return { success: true, data: { report: await this.safety.reviewOne(id) } };
  }

  @Post(':id/status')
  @HttpCode(200)
  async step(@Param('id') id: string, @Body() { status, note }: ReviewStepDto) {
    return { success: true, data: { report: await this.safety.reviewStep(id, status, note) } };
  }
}
