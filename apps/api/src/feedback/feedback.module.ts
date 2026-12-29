import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { AuthRateLimiter } from '../auth/auth-rate-limiter';
import { UsersModule } from '../users/users.module';
import { FeedbackController, FeedbackReviewController } from './feedback.controller';
import {
  Feedback,
  FEEDBACK_REPOSITORY,
  FeedbackSchema,
  InMemoryFeedbackRepository,
  MongoFeedbackRepository,
} from './feedback.repository';
import { FeedbackService } from './feedback.service';

const withMongo = Boolean(process.env.MONGO_URI);

@Module({
  imports: [
    ...(withMongo
      ? [
          MongooseModule.forFeature(
            [{ name: Feedback.name, schema: FeedbackSchema }],
            'DATABASE_CONNECTION',
          ),
        ]
      : []),
    UsersModule,
  ],
  controllers: [FeedbackController, FeedbackReviewController],
  providers: [
    {
      provide: FEEDBACK_REPOSITORY,
      useClass: withMongo ? MongoFeedbackRepository : InMemoryFeedbackRepository,
    },
    AuthRateLimiter,
    FeedbackService,
  ],
  exports: [FeedbackService],
})
export class FeedbackModule {}
