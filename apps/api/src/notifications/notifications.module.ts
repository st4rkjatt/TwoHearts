import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { AuthModule } from '../auth/auth.module';
import { CouplesModule } from '../couples/couples.module';
import { UsersModule } from '../users/users.module';
import {
  APP_NOTIFICATIONS_REPOSITORY,
  InMemoryAppNotificationsRepository,
  MongoAppNotificationsRepository,
} from './app-notification.repository';
import { AppNotification, AppNotificationSchema } from './app-notification.schema';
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
        [
          { name: NotificationDevice.name, schema: NotificationDeviceSchema },
          { name: AppNotification.name, schema: AppNotificationSchema },
        ],
        'DATABASE_CONNECTION',
      ),
    ]
  : [];

@Module({
  imports: [
    ...mongoImports,
    forwardRef(() => AuthModule),
    forwardRef(() => UsersModule),
    forwardRef(() => CouplesModule),
  ],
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
    InMemoryAppNotificationsRepository,
    ...(process.env.MONGO_URI ? [MongoAppNotificationsRepository] : []),
    {
      provide: APP_NOTIFICATIONS_REPOSITORY,
      inject: [
        InMemoryAppNotificationsRepository,
        ...(process.env.MONGO_URI ? [MongoAppNotificationsRepository] : []),
      ],
      useFactory: (
        memory: InMemoryAppNotificationsRepository,
        mongo?: MongoAppNotificationsRepository,
      ) => mongo ?? memory,
    },
    NotificationsService,
  ],
  exports: [NotificationsService],
})
export class NotificationsModule {}
