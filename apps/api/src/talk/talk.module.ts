import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { AuthModule } from '../auth/auth.module';
import { CouplesModule } from '../couples/couples.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { UsersModule } from '../users/users.module';
import { TalkController } from './talk.controller';
import { TalkGateway } from './talk.gateway';
import { TalkPresenceService } from './talk-presence.service';
import { TalkService } from './talk.service';
import { TalkSession, TalkSessionSchema } from './talk-session.schema';
import {
  InMemoryTalkSessionsRepository,
  MongoTalkSessionsRepository,
  TALK_SESSIONS_REPOSITORY,
} from './talk-sessions.repository';

const mongoImports = process.env.MONGO_URI
  ? [
      MongooseModule.forFeature(
        [{ name: TalkSession.name, schema: TalkSessionSchema }],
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
  controllers: [TalkController],
  providers: [
    InMemoryTalkSessionsRepository,
    ...(process.env.MONGO_URI ? [MongoTalkSessionsRepository] : []),
    {
      provide: TALK_SESSIONS_REPOSITORY,
      inject: [
        InMemoryTalkSessionsRepository,
        ...(process.env.MONGO_URI ? [MongoTalkSessionsRepository] : []),
      ],
      useFactory: (memory: InMemoryTalkSessionsRepository, mongo?: MongoTalkSessionsRepository) =>
        mongo ?? memory,
    },
    TalkPresenceService,
    TalkService,
    TalkGateway,
  ],
})
export class TalkModule {}
