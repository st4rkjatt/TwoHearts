import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { AuthModule } from '../auth/auth.module';
import { UsersModule } from '../users/users.module';
import { AccountDeletionController } from './account-deletion.controller';
import {
  ACCOUNT_DELETION_REPOSITORY,
  InMemoryAccountDeletionRepository,
  MongoAccountDeletionRepository,
} from './account-deletion.repository';
import { AccountDeletionRequest, AccountDeletionRequestSchema } from './account-deletion.schema';
import { AccountDeletionService } from './account-deletion.service';

const withMongo = Boolean(process.env.MONGO_URI);

@Module({
  imports: [
    ...(withMongo
      ? [
          MongooseModule.forFeature(
            [{ name: AccountDeletionRequest.name, schema: AccountDeletionRequestSchema }],
            'DATABASE_CONNECTION',
          ),
        ]
      : []),
    forwardRef(() => AuthModule),
    forwardRef(() => UsersModule),
  ],
  controllers: [AccountDeletionController],
  providers: [
    {
      provide: ACCOUNT_DELETION_REPOSITORY,
      useClass: withMongo ? MongoAccountDeletionRepository : InMemoryAccountDeletionRepository,
    },
    AccountDeletionService,
  ],
})
export class AccountDeletionModule {}
