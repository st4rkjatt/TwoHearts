import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { AdminGuard } from '../admin/admin.guard';
import { AuthModule } from '../auth/auth.module';
import { AuthRateLimiter } from '../auth/auth-rate-limiter';
import { CouplesModule } from '../couples/couples.module';
import { MessagesModule } from '../messages/messages.module';
import { UsersModule } from '../users/users.module';
import { BlocksModule } from './blocks.module';
import {
  InMemoryReportsRepository,
  MongoReportsRepository,
  REPORTS_REPOSITORY,
  SafetyReport,
  SafetyReportSchema,
} from './reports.repository';
import { ReportReviewController, SafetyController } from './safety.controller';
import { SafetyService } from './safety.service';

const withMongo = Boolean(process.env.MONGO_URI);

@Module({
  imports: [
    ...(withMongo
      ? [
          MongooseModule.forFeature(
            [{ name: SafetyReport.name, schema: SafetyReportSchema }],
            'DATABASE_CONNECTION',
          ),
        ]
      : []),
    AuthModule,
    BlocksModule,
    CouplesModule,
    MessagesModule,
    UsersModule,
  ],
  controllers: [SafetyController, ReportReviewController],
  providers: [
    {
      provide: REPORTS_REPOSITORY,
      useClass: withMongo ? MongoReportsRepository : InMemoryReportsRepository,
    },
    AdminGuard,
    AuthRateLimiter,
    SafetyService,
  ],
})
export class SafetyModule {}
