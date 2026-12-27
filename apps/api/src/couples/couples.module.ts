import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { AuthRateLimiter } from '../auth/auth-rate-limiter';
import { MessagesModule } from '../messages/messages.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { BlocksModule } from '../safety/blocks.module';
import { UsersModule } from '../users/users.module';
import { Couple, CoupleSchema } from './couple.schema';
import { CouplesController } from './couples.controller';
import {
  InMemoryCouplesRepository,
  MongoCouplesRepository,
  COUPLES_REPOSITORY,
} from './couples.repository';
import { CouplesService } from './couples.service';

const mongoImports = process.env.MONGO_URI
  ? [
      MongooseModule.forFeature(
        [{ name: Couple.name, schema: CoupleSchema }],
        'DATABASE_CONNECTION',
      ),
    ]
  : [];

@Module({
  imports: [
    ...mongoImports,
    BlocksModule,
    forwardRef(() => UsersModule),
    forwardRef(() => NotificationsModule),
    forwardRef(() => MessagesModule),
  ],
  controllers: [CouplesController],
  providers: [
    InMemoryCouplesRepository,
    ...(process.env.MONGO_URI ? [MongoCouplesRepository] : []),
    {
      provide: COUPLES_REPOSITORY,
      inject: [
        InMemoryCouplesRepository,
        ...(process.env.MONGO_URI ? [MongoCouplesRepository] : []),
      ],
      useFactory: (inMemory: InMemoryCouplesRepository, mongo?: MongoCouplesRepository) =>
        mongo ?? inMemory,
    },
    AuthRateLimiter,
    CouplesService,
  ],
  exports: [COUPLES_REPOSITORY, CouplesService],
})
export class CouplesModule {}
