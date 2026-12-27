import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { AuthModule } from '../auth/auth.module';
import { CouplesModule } from '../couples/couples.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { CHAT_KEYS, ChatKey, ChatKeySchema, InMemoryChatKeys, MongoChatKeys } from './chat-keys';
import { Message, MessageSchema, MessageSeen, MessageSeenSchema } from './message.schema';
import {
  InMemoryMessagesRepository,
  MongoMessagesRepository,
  MESSAGES_REPOSITORY,
} from './messages.repository';
import { InMemoryMessageFiles, MESSAGE_FILES, MongoMessageFiles } from './message-files';
import { MessageRateLimiter } from './message-rate-limiter';
import { MessagesController } from './messages.controller';
import { MessagesGateway } from './messages.gateway';
import { MessagesService } from './messages.service';
import { SessionCloser } from './session-closer';

const mongoImports = process.env.MONGO_URI
  ? [
      MongooseModule.forFeature(
        [
          { name: Message.name, schema: MessageSchema },
          { name: MessageSeen.name, schema: MessageSeenSchema },
          { name: ChatKey.name, schema: ChatKeySchema },
        ],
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
    InMemoryMessageFiles,
    ...(process.env.MONGO_URI ? [MongoMessageFiles] : []),
    {
      provide: MESSAGE_FILES,
      inject: [InMemoryMessageFiles, ...(process.env.MONGO_URI ? [MongoMessageFiles] : [])],
      useFactory: (memory: InMemoryMessageFiles, mongo?: MongoMessageFiles) => mongo ?? memory,
    },
    InMemoryChatKeys,
    ...(process.env.MONGO_URI ? [MongoChatKeys] : []),
    {
      provide: CHAT_KEYS,
      inject: [InMemoryChatKeys, ...(process.env.MONGO_URI ? [MongoChatKeys] : [])],
      useFactory: (memory: InMemoryChatKeys, mongo?: MongoChatKeys) => mongo ?? memory,
    },
    { provide: MessageRateLimiter, useFactory: () => new MessageRateLimiter() },
    MessagesService,
    MessagesGateway,
    SessionCloser,
  ],
  exports: [MessagesGateway, MESSAGES_REPOSITORY],
})
export class MessagesModule {}
