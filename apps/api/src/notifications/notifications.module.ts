import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { AuthModule } from '../auth/auth.module';
import {
  InMemoryNotificationDeviceRepository,
  MongoNotificationDeviceRepository,
  NOTIFICATION_DEVICE_REPOSITORY,
} from './notification-device.repository';
import { NotificationDevice, NotificationDeviceSchema } from './notification-device.schema';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

const mongoImports = process.env.MONGO_URI
  ? [
      MongooseModule.forFeature(
        [{ name: NotificationDevice.name, schema: NotificationDeviceSchema }],
        'DATABASE_CONNECTION',
      ),
    ]
  : [];

@Module({
  imports: [...mongoImports, AuthModule],
  controllers: [NotificationsController],
  providers: [
    InMemoryNotificationDeviceRepository,
    ...(process.env.MONGO_URI ? [MongoNotificationDeviceRepository] : []),
    {
      provide: NOTIFICATION_DEVICE_REPOSITORY,
      inject: [
        InMemoryNotificationDeviceRepository,
        ...(process.env.MONGO_URI ? [MongoNotificationDeviceRepository] : []),
      ],
      useFactory: (
        memory: InMemoryNotificationDeviceRepository,
        mongo?: MongoNotificationDeviceRepository,
      ) => mongo ?? memory,
    },
    NotificationsService,
  ],
  exports: [NotificationsService],
})
export class NotificationsModule {}
