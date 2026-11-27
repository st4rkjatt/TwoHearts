import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { MongooseModule } from '@nestjs/mongoose';

import { JwtAccessGuard } from '../auth/auth.guard';
import { User, UserSchema } from './user.schema';
import {
  InMemoryUsersRepository,
  MongoUsersRepository,
  USERS_REPOSITORY,
} from './users.repository';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

const mongoImports = process.env.MONGO_URI
  ? [MongooseModule.forFeature([{ name: User.name, schema: UserSchema }], 'DATABASE_CONNECTION')]
  : [];

@Module({
  imports: [
    ...mongoImports,
    JwtModule.register({
      secret: process.env.AUTH_JWT_SECRET ?? 'twohearts-development-only-secret',
    }),
  ],
  controllers: [UsersController],
  providers: [
    InMemoryUsersRepository,
    ...(process.env.MONGO_URI ? [MongoUsersRepository] : []),
    {
      provide: USERS_REPOSITORY,
      inject: [InMemoryUsersRepository, ...(process.env.MONGO_URI ? [MongoUsersRepository] : [])],
      useFactory: (inMemory: InMemoryUsersRepository, mongo?: MongoUsersRepository) =>
        mongo ?? inMemory,
    },
    UsersService,
    JwtAccessGuard,
  ],
  exports: [USERS_REPOSITORY, UsersService, JwtAccessGuard, JwtModule],
})
export class UsersModule {}
