import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsString, MaxLength, MinLength } from 'class-validator';

import { PageDto, trimmed } from '../common/paging';
import { MAX_TEAM_TEXT } from '../notifications/app-notification.schema';
import { AdminActivity } from './admin-activity';
import type { CurrentAdminUser } from './admin-auth.service';
import { AdminOnly, CurrentAdmin } from './admin.guard';
import { AnnouncementsService, type Audience, AUDIENCES, MAX_TITLE } from './announcements';
import { PartnerReminder } from './partner-reminder';

export class AnnouncementDto {
  @Transform(trimmed) @IsString() @MinLength(3) @MaxLength(MAX_TITLE) title!: string;
  @Transform(trimmed) @IsString() @MinLength(3) @MaxLength(MAX_TEAM_TEXT) text!: string;
  @IsIn(AUDIENCES) audience!: Audience;
}
export class SwitchDto {
  @IsBoolean() on!: boolean;
}

@Controller('admin/news')
@AdminOnly('announce')
export class AdminNewsController {
  constructor(
    private readonly news: AnnouncementsService,
    private readonly reminder: PartnerReminder,
    private readonly activity: AdminActivity,
  ) {}

  @Post('search')
  @HttpCode(200)
  async list(@Body() query: PageDto) {
    return { success: true, data: await this.news.list(query) };
  }

  @Get('sizes')
  async sizes() {
    return { success: true, data: await this.news.sizes() };
  }

  @Get('reminder')
  async state() {
    return { success: true, data: await this.reminder.state() };
  }

  @Post('reminder')
  @HttpCode(200)
  async turn(@CurrentAdmin() by: CurrentAdminUser, @Body() { on }: SwitchDto) {
    const detail = on ? 'on' : 'off';
    const state = await this.activity.doing(by.name, 'reminder-switched', { detail }, () =>
      this.reminder.turn(on, by.name),
    );
    return { success: true, data: state };
  }

  /** Only writes it down. Nobody gets anything before the first step. */
  @Post()
  @HttpCode(200)
  async begin(@CurrentAdmin() by: CurrentAdminUser, @Body() input: AnnouncementDto) {
    const { title, text, audience } = input;
    const news = await this.activity.doing(by.name, 'news-sent', { detail: title }, () =>
      this.news.begin(by.name, { title, text, audience }),
    );
    return { success: true, data: { news } };
  }

  @Post(':id/step')
  @HttpCode(200)
  async step(@Param('id') id: string) {
    return { success: true, data: { news: await this.news.step(id) } };
  }

  @Post(':id/take-back')
  @HttpCode(200)
  async takeBack(@CurrentAdmin() by: CurrentAdminUser, @Param('id') id: string) {
    const { title: detail } = await this.news.known(id);
    const news = await this.activity.doing(by.name, 'news-taken-back', { detail }, () =>
      this.news.takeBack(id),
    );
    return { success: true, data: { news } };
  }
}
