import { Injectable } from '@nestjs/common';
import { InjectModel, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Model } from 'mongoose';

export const BLOCKS_REPOSITORY = Symbol('BLOCKS_REPOSITORY');

@Schema({ collection: 'blocks' })
export class Block {
  @Prop({ required: true }) blockerUserId!: string;
  @Prop({ required: true, index: true }) blockedUserId!: string;
  @Prop({ type: Date, required: true }) blockedAt!: Date;
}
export const BlockSchema = SchemaFactory.createForClass(Block);
BlockSchema.index({ blockerUserId: 1, blockedUserId: 1 }, { unique: true });

export type StoredBlock = { blockerUserId: string; blockedUserId: string; blockedAt: Date };

export interface BlocksRepository {
  /** Blocking twice changes nothing. */
  add(blockerUserId: string, blockedUserId: string, now: Date): Promise<void>;
  remove(blockerUserId: string, blockedUserId: string): Promise<void>;
  /** Newest first. */
  listBy(blockerUserId: string): Promise<StoredBlock[]>;
  /** Whether either of them blocked the other. */
  between(oneId: string, otherId: string): Promise<boolean>;
}

@Injectable()
export class InMemoryBlocksRepository implements BlocksRepository {
  private readonly blocks = new Map<string, StoredBlock>();

  async add(blockerUserId: string, blockedUserId: string, blockedAt: Date) {
    const key = `${blockerUserId}:${blockedUserId}`;
    if (!this.blocks.has(key)) this.blocks.set(key, { blockerUserId, blockedUserId, blockedAt });
  }
  async remove(blockerUserId: string, blockedUserId: string) {
    this.blocks.delete(`${blockerUserId}:${blockedUserId}`);
  }
  async listBy(blockerUserId: string) {
    return [...this.blocks.values()]
      .filter((block) => block.blockerUserId === blockerUserId)
      .sort((a, b) => b.blockedAt.getTime() - a.blockedAt.getTime());
  }
  async between(oneId: string, otherId: string) {
    return this.blocks.has(`${oneId}:${otherId}`) || this.blocks.has(`${otherId}:${oneId}`);
  }
}

@Injectable()
export class MongoBlocksRepository implements BlocksRepository {
  constructor(
    @InjectModel(Block.name, 'DATABASE_CONNECTION') private readonly model: Model<Block>,
  ) {}

  async add(blockerUserId: string, blockedUserId: string, blockedAt: Date) {
    await this.model
      .updateOne(
        { blockerUserId, blockedUserId },
        { $setOnInsert: { blockedAt } },
        { upsert: true },
      )
      .exec()
      .catch((error: { code?: number }) => {
        // Tapped on two phones at once: it is there already.
        if (error.code !== 11000) throw error;
      });
  }
  async remove(blockerUserId: string, blockedUserId: string) {
    await this.model.deleteOne({ blockerUserId, blockedUserId }).exec();
  }
  async listBy(blockerUserId: string) {
    const values = await this.model.find({ blockerUserId }).sort({ blockedAt: -1 }).lean().exec();
    return values.map(({ blockedUserId, blockedAt }) => ({
      blockerUserId,
      blockedUserId,
      blockedAt,
    }));
  }
  async between(oneId: string, otherId: string) {
    const found = await this.model
      .exists({
        $or: [
          { blockerUserId: oneId, blockedUserId: otherId },
          { blockerUserId: otherId, blockedUserId: oneId },
        ],
      })
      .exec();
    return found !== null;
  }
}
