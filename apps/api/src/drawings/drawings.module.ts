import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { AuthModule } from '../auth/auth.module';
import { CouplesModule } from '../couples/couples.module';
import { MessagesModule } from '../messages/messages.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { Drawing, DrawingSchema } from './drawing.schema';
import { DrawingsController } from './drawings.controller';
import {
  DRAWINGS_REPOSITORY,
  InMemoryDrawingsRepository,
  MongoDrawingsRepository,
} from './drawings.repository';
import { DrawingsService } from './drawings.service';

const mongoImports = process.env.MONGO_URI
  ? [
      MongooseModule.forFeature(
        [{ name: Drawing.name, schema: DrawingSchema }],
        'DATABASE_CONNECTION',
      ),
    ]
  : [];

@Module({
  imports: [...mongoImports, AuthModule, CouplesModule, MessagesModule, NotificationsModule],
  controllers: [DrawingsController],
  providers: [
    InMemoryDrawingsRepository,
    ...(process.env.MONGO_URI ? [MongoDrawingsRepository] : []),
    {
      provide: DRAWINGS_REPOSITORY,
      inject: [
        InMemoryDrawingsRepository,
        ...(process.env.MONGO_URI ? [MongoDrawingsRepository] : []),
      ],
      useFactory: (memory: InMemoryDrawingsRepository, mongo?: MongoDrawingsRepository) =>
        mongo ?? memory,
    },
    DrawingsService,
  ],
  exports: [DrawingsService],
})
export class DrawingsModule {}
