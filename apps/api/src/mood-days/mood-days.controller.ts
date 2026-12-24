import { Body, Controller, Get, Header, Param, Put, UseGuards } from '@nestjs/common';
import { IsIn, Matches } from 'class-validator';

import { JwtAccessGuard } from '../auth/auth.guard';
import type { AuthenticatedRequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { DAY_MOODS, type DayMood } from './mood-day.schema';
import { MoodDaysService } from './mood-days.service';

export class MoodDayParams {
  @Matches(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, { message: 'day must be YYYY-MM-DD' })
  day!: string;
}

export class SetMoodDayDto {
  @IsIn(DAY_MOODS)
  mood!: DayMood;
}

@Controller('mood-days')
@UseGuards(JwtAccessGuard)
export class MoodDaysController {
  constructor(private readonly moodDays: MoodDaysService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentUser() user: AuthenticatedRequestUser) {
    return { success: true, data: await this.moodDays.list(user) };
  }

  @Put(':day')
  async set(
    @CurrentUser() user: AuthenticatedRequestUser,
    @Param() { day }: MoodDayParams,
    @Body() { mood }: SetMoodDayDto,
  ) {
    return { success: true, data: await this.moodDays.set(user, day, mood) };
  }
}
