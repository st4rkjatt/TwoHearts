import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { AuthModule } from '../auth/auth.module';
import { CouplesModule } from '../couples/couples.module';
import { MessagesModule } from '../messages/messages.module';
import { UsersModule } from '../users/users.module';
import { MoodDay, MoodDaySchema } from './mood-day.schema';
import { MoodDaysController } from './mood-days.controller';
import {
  InMemoryMoodDaysRepository,
  MongoMoodDaysRepository,
  MOOD_DAYS_REPOSITORY,
} from './mood-days.repository';
import { MoodDaysService } from './mood-days.service';

const withMongo = Boolean(process.env.MONGO_URI);

@Module({
  imports: [
    ...(withMongo
      ? [
          MongooseModule.forFeature(
            [{ name: MoodDay.name, schema: MoodDaySchema }],
            'DATABASE_CONNECTION',
          ),
        ]
      : []),
    forwardRef(() => AuthModule),
    forwardRef(() => CouplesModule),
    forwardRef(() => MessagesModule),
    forwardRef(() => UsersModule),
  ],
  controllers: [MoodDaysController],
  providers: [
    {
      provide: MOOD_DAYS_REPOSITORY,
      useClass: withMongo ? MongoMoodDaysRepository : InMemoryMoodDaysRepository,
    },
    MoodDaysService,
  ],
  exports: [MoodDaysService],
})
export class MoodDaysModule {}
