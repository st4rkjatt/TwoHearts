import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type CoupleDocument = HydratedDocument<Couple>;
export type CoupleStatus = 'pending' | 'connected' | 'unpaired';

@Schema({ collection: 'couples', timestamps: true })
export class Couple {
  @Prop({
    type: [String],
    required: true,
    validate: [(ids: string[]) => ids.length <= 2, 'A couple has at most two members'],
  })
  userIds!: string[];

  @Prop({ required: true, enum: ['pending', 'connected', 'unpaired'], index: true })
  status!: CoupleStatus;

  @Prop({ required: true, index: true })
  createdByUserId!: string;

  @Prop({ required: true, select: false, index: true })
  pairingCodeHash!: string;

  @Prop({ required: true, select: false })
  pairingCodeExpiresAt!: Date;

  @Prop({ type: Date, select: false })
  pairingCodeConsumedAt?: Date;

  @Prop({ type: Date })
  connectedAt?: Date;
}

export const CoupleSchema = SchemaFactory.createForClass(Couple);
CoupleSchema.index({ status: 1, userIds: 1 });
CoupleSchema.index({ pairingCodeHash: 1, status: 1 });
