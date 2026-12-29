import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { loadEnvironment } from '@twohearts/config';

import { DiagnosticsModule } from './diagnostics/crash-reports';
import { MetricsModule } from './metrics/pair-metrics';
import { DatabaseModule } from './database/database.module';
import { HealthModule } from './health/health.module';
import { AuthModule } from './auth/auth.module';
import { CouplesModule } from './couples/couples.module';
import { MessagesModule } from './messages/messages.module';
import { DrawingsModule } from './drawings/drawings.module';
import { NotificationsModule } from './notifications/notifications.module';
import { MoodDaysModule } from './mood-days/mood-days.module';
import { TalkModule } from './talk/talk.module';
import { AccountDeletionModule } from './account-deletion/account-deletion.module';
import { AdminModule } from './admin/admin.module';
import { FeedbackModule } from './feedback/feedback.module';
import { ExperimentsModule } from './experiments/experiments.module';
import { LegalModule } from './legal/legal.module';
import { SafetyModule } from './safety/safety.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: (config: Record<string, unknown>) => loadEnvironment(config),
    }),
    DatabaseModule.register(),
    HealthModule,
    AuthModule,
    CouplesModule,
    MessagesModule,
    DrawingsModule,
    NotificationsModule,
    TalkModule,
    MoodDaysModule,
    AccountDeletionModule,
    AdminModule,
    SafetyModule,
    FeedbackModule,
    DiagnosticsModule,
    MetricsModule,
    ExperimentsModule,
    LegalModule,
  ],
})
export class AppModule {}
