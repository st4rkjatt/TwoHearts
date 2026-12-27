import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Module,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

import { JwtAccessGuard } from '../auth/auth.guard';
import { AuthModule } from '../auth/auth.module';
import { AuthenticatedRequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { CouplesModule } from '../couples/couples.module';
import { DrawingsModule } from '../drawings/drawings.module';
import { DrawingsService } from '../drawings/drawings.service';
import { CouplesService } from '../couples/couples.service';
import { MessagesGateway } from '../messages/messages.gateway';
import { MessagesModule } from '../messages/messages.module';
import { MoodDaysModule } from '../mood-days/mood-days.module';
import { MoodDaysService } from '../mood-days/mood-days.service';
import type { QuestionLanguage } from './daily-questions';
import {
  EXPERIMENTS_REPOSITORY,
  ExperimentsRepository,
  InMemoryExperimentsRepository,
  MongoExperimentsRepository,
} from './experiments.repository';
import { DailyAnswer, DailyAnswerSchema, DoorHug, DoorHugSchema } from './experiments.schemas';
import { experimentsOn, ExperimentsService } from './experiments.service';

const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export class LeaveHugDto {
  @IsString() @Matches(/^[A-Za-z0-9_-]{16,64}$/) clientActionId!: string;
}
export class HugParams {
  @IsString() @MinLength(1) @MaxLength(64) id!: string;
}
export class AnswerHugDto {
  @IsBoolean() accept!: boolean;
}
export class DayParams {
  @Matches(DAY, { message: 'day must be YYYY-MM-DD' }) day!: string;
}
export class LanguageQuery {
  @IsOptional() @IsIn(['en', 'hi']) language?: QuestionLanguage;
}
export class AnswerDto {
  @IsString()
  @MinLength(1)
  @MaxLength(280)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  answer!: string;
}

@Controller('experiments')
@UseGuards(JwtAccessGuard)
export class ExperimentsController {
  constructor(private readonly experiments: ExperimentsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  on() {
    return { success: true, data: { on: experimentsOn() } };
  }

  @Get('door-hug')
  async hugs(@CurrentUser() user: AuthenticatedRequestUser) {
    return { success: true, data: await this.experiments.hugs(user) };
  }

  @Post('door-hug')
  @HttpCode(200)
  async leaveHug(
    @CurrentUser() user: AuthenticatedRequestUser,
    @Body() { clientActionId }: LeaveHugDto,
  ) {
    return { success: true, data: await this.experiments.leaveHug(user, clientActionId) };
  }

  @Delete('door-hug/:id')
  async takeHugBack(@CurrentUser() user: AuthenticatedRequestUser, @Param() { id }: HugParams) {
    return { success: true, data: await this.experiments.takeHugBack(user, id) };
  }

  @Post('door-hug/:id/answer')
  @HttpCode(200)
  async answerHug(
    @CurrentUser() user: AuthenticatedRequestUser,
    @Param() { id }: HugParams,
    @Body() { accept }: AnswerHugDto,
  ) {
    return { success: true, data: await this.experiments.answerHug(user, id, accept) };
  }

  @Get('daily-question/:day')
  async question(
    @CurrentUser() user: AuthenticatedRequestUser,
    @Param() { day }: DayParams,
    @Query() { language }: LanguageQuery,
  ) {
    return { success: true, data: await this.experiments.question(user, day, language ?? 'en') };
  }

  @Put('daily-question/:day')
  async answer(
    @CurrentUser() user: AuthenticatedRequestUser,
    @Param() { day }: DayParams,
    @Query() { language }: LanguageQuery,
    @Body() { answer }: AnswerDto,
  ) {
    return {
      success: true,
      data: await this.experiments.answerQuestion(user, day, answer, language ?? 'en'),
    };
  }

  @Get('our-week/:day')
  @Header('Cache-Control', 'no-store')
  async week(
    @CurrentUser() user: AuthenticatedRequestUser,
    @Param() { day }: DayParams,
    @Query() { language }: LanguageQuery,
  ) {
    return { success: true, data: await this.experiments.week(user, day, language ?? 'en') };
  }
}

const withMongo = Boolean(process.env.MONGO_URI);

/** Later ideas, each off until EXPERIMENTS names it. Nothing here sends a push or a reminder. */
@Module({
  imports: [
    ...(withMongo
      ? [
          MongooseModule.forFeature(
            [
              { name: DoorHug.name, schema: DoorHugSchema },
              { name: DailyAnswer.name, schema: DailyAnswerSchema },
            ],
            'DATABASE_CONNECTION',
          ),
        ]
      : []),
    AuthModule,
    CouplesModule,
    DrawingsModule,
    MessagesModule,
    MoodDaysModule,
  ],
  controllers: [ExperimentsController],
  providers: [
    {
      provide: EXPERIMENTS_REPOSITORY,
      useClass: withMongo ? MongoExperimentsRepository : InMemoryExperimentsRepository,
    },
    {
      provide: ExperimentsService,
      inject: [
        CouplesService,
        EXPERIMENTS_REPOSITORY,
        MessagesGateway,
        DrawingsService,
        MoodDaysService,
      ],
      useFactory: (
        couples: CouplesService,
        repository: ExperimentsRepository,
        gateway: MessagesGateway,
        drawings: DrawingsService,
        moodDays: MoodDaysService,
      ) => new ExperimentsService(couples, repository, gateway, drawings, moodDays),
    },
  ],
})
export class ExperimentsModule {}
