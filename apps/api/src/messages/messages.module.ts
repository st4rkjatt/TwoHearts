import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { AuthModule } from '../auth/auth.module';
import { CouplesModule } from '../couples/couples.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { UsersModule } from '../users/users.module';
import { Message, MessageSchema } from './message.schema';
import {
  InMemoryMessagesRepository,
  MongoMessagesRepository,
  MESSAGES_REPOSITORY,
} from './messages.repository';
import { MessageRateLimiter } from './message-rate-limiter';
import { MessagesController } from './messages.controller';
import { MessagesGateway } from './messages.gateway';
import { MessagesService } from './messages.service';

const mongoImports = process.env.MONGO_URI
  ? [
      MongooseModule.forFeature(
        [{ name: Message.name, schema: MessageSchema }],
        'DATABASE_CONNECTION',
      ),
    ]
  : [];

@Module({
  imports: [
    ...mongoImports,
    forwardRef(() => AuthModule),
    forwardRef(() => CouplesModule),
    forwardRef(() => NotificationsModule),
    forwardRef(() => UsersModule),
  ],
  controllers: [MessagesController],
  providers: [
    InMemoryMessagesRepository,
    ...(process.env.MONGO_URI ? [MongoMessagesRepository] : []),
    {
      provide: MESSAGES_REPOSITORY,
      inject: [
        InMemoryMessagesRepository,
        ...(process.env.MONGO_URI ? [MongoMessagesRepository] : []),
      ],
      useFactory: (memory: InMemoryMessagesRepository, mongo?: MongoMessagesRepository) =>
        mongo ?? memory,
    },
    { provide: MessageRateLimiter, useFactory: () => new MessageRateLimiter() },
    MessagesService,
    MessagesGateway,
  ],
  exports: [MessagesGateway],
})
export class MessagesModule {}
