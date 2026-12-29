import { Body, Controller, Delete, Get, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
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

import { AdminActivity } from '../admin/admin-activity';
import type { CurrentAdminUser } from '../admin/admin-auth.service';
import { AdminOnly, CurrentAdmin } from '../admin/admin.guard';
import { JwtAccessGuard } from '../auth/auth.guard';
import { AuthenticatedRequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { PageDto, trimmed } from '../common/paging';
import {
  REPORT_CATEGORIES,
  REPORT_STATUSES,
  type ReportCategory,
  type ReportStatus,
} from './reports.repository';
import { SafetyService } from './safety.service';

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

export class ReviewQueryDto extends PageDto {
  @IsIn(REPORT_STATUSES) status!: ReportStatus;
  @IsOptional() @IsIn(REPORT_CATEGORIES) category?: ReportCategory;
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

/** For the team's admin pages. */
@Controller('admin/reports')
@AdminOnly('reports')
export class ReportReviewController {
  constructor(
    private readonly safety: SafetyService,
    private readonly activity: AdminActivity,
  ) {}

  @Post('search')
  @HttpCode(200)
  async queue(@Body() query: ReviewQueryDto) {
    return { success: true, data: await this.safety.reviewQueue(query) };
  }

  /** It shows a couple's messages, so it is written down who looked. */
  @Get(':id')
  async one(@CurrentAdmin() by: CurrentAdminUser, @Param('id') id: string) {
    const report = await this.safety.reviewOne(id);
    await this.activity.note(by.name, 'report-opened', { reportId: id });
    return { success: true, data: { report } };
  }

  @Post(':id/status')
  @HttpCode(200)
  async step(
    @CurrentAdmin() by: CurrentAdminUser,
    @Param('id') id: string,
    @Body() { status, note }: ReviewStepDto,
  ) {
    const report = await this.activity.doing(
      by.name,
      'report-moved',
      { reportId: id, detail: status },
      () => this.safety.reviewStep(id, status, note, by.name),
    );
    return { success: true, data: { report } };
  }
}
