import { Body, Controller, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';

import { AdminActivity } from '../admin/admin-activity';
import type { CurrentAdminUser } from '../admin/admin-auth.service';
import { AdminOnly, CurrentAdmin } from '../admin/admin.guard';
import { JwtAccessGuard } from '../auth/auth.guard';
import type { AuthenticatedRequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { gather, PageDto, trimmed } from '../common/paging';
import {
  FEEDBACK_KINDS,
  FEEDBACK_STATUSES,
  type FeedbackKind,
  type FeedbackStatus,
  MAX_FEEDBACK,
} from './feedback.repository';
import { FeedbackService } from './feedback.service';

export class FeedbackDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{16,64}$/) clientFeedbackId!: string;
  @IsIn(FEEDBACK_KINDS) kind!: FeedbackKind;
  @Transform(trimmed) @IsString() @MinLength(3) @MaxLength(MAX_FEEDBACK) text!: string;
  @IsOptional() @IsString() @Matches(/^[\w.+-]{1,40}$/) appVersion?: string;
  @IsOptional() @IsString() @Matches(/^[\w .-]{1,40}$/) system?: string;
}
export class FeedbackQueryDto extends PageDto {
  @IsOptional() @IsIn(FEEDBACK_STATUSES) status?: FeedbackStatus;
  @IsOptional() @IsIn(FEEDBACK_KINDS) kind?: FeedbackKind;
}
export class FeedbackStatusDto {
  @IsIn(FEEDBACK_STATUSES) status!: FeedbackStatus;
}

@Controller('feedback')
@UseGuards(JwtAccessGuard)
export class FeedbackController {
  constructor(private readonly feedback: FeedbackService) {}

  @Post()
  @HttpCode(200)
  async add(@CurrentUser() { id }: AuthenticatedRequestUser, @Body() input: FeedbackDto) {
    await this.feedback.add(id, input);
    return { success: true, data: {} };
  }
}

/** For the team's admin pages. */
@Controller('admin/feedback')
export class FeedbackReviewController {
  constructor(
    private readonly feedback: FeedbackService,
    private readonly activity: AdminActivity,
  ) {}

  @Post('search')
  @HttpCode(200)
  @AdminOnly('feedback.read')
  async list(@Body() query: FeedbackQueryDto) {
    return { success: true, data: await this.feedback.list(query) };
  }

  /** The same as in the list, for a file. */
  @Post('export')
  @HttpCode(200)
  @AdminOnly('export')
  async export(
    @CurrentAdmin() by: CurrentAdminUser,
    @Body() { before, ...query }: FeedbackQueryDto,
  ) {
    if (!before) await this.activity.note(by.name, 'exported', { detail: 'feedback' });
    const load = (from?: string) => this.feedback.list({ ...query, before: from });
    return { success: true, data: await gather(load, before) };
  }

  @Post(':id/status')
  @HttpCode(200)
  @AdminOnly('feedback.act')
  async move(
    @CurrentAdmin() by: CurrentAdminUser,
    @Param('id') id: string,
    @Body() { status }: FeedbackStatusDto,
  ) {
    const feedback = await this.feedback.move(id, status);
    const about = { userId: feedback.userId, detail: status };
    await this.activity.note(by.name, 'feedback-moved', about);
    return { success: true, data: { feedback } };
  }
}
