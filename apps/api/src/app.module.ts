import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { loadEnvironment } from '@twohearts/config';

import { DatabaseModule } from './database/database.module';
import { HealthModule } from './health/health.module';
import { AuthModule } from './auth/auth.module';
import { CouplesModule } from './couples/couples.module';
import { MessagesModule } from './messages/messages.module';
import { DrawingsModule } from './drawings/drawings.module';
import { NotificationsModule } from './notifications/notifications.module';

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
  ],
})
export class AppModule {}
