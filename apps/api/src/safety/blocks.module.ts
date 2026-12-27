import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import {
  Block,
  BLOCKS_REPOSITORY,
  BlockSchema,
  InMemoryBlocksRepository,
  MongoBlocksRepository,
} from './blocks.repository';

const withMongo = Boolean(process.env.MONGO_URI);

/** Only the list of who blocked whom, so that connecting can ask it without knowing the rest. */
@Module({
  imports: withMongo
    ? [
        MongooseModule.forFeature(
          [{ name: Block.name, schema: BlockSchema }],
          'DATABASE_CONNECTION',
        ),
      ]
    : [],
  providers: [
    {
      provide: BLOCKS_REPOSITORY,
      useClass: withMongo ? MongoBlocksRepository : InMemoryBlocksRepository,
    },
  ],
  exports: [BLOCKS_REPOSITORY],
})
export class BlocksModule {}
