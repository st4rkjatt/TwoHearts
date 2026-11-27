import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type DrawingDocument = HydratedDocument<Drawing>;
export type DrawingStatus = 'pending' | 'delivered';

@Schema({ collection: 'drawings', timestamps: true })
export class Drawing {
  @Prop({ required: true, index: true }) coupleId!: string;
  @Prop({ required: true, index: true }) senderUserId!: string;
  @Prop({ required: true, maxlength: 80 }) title!: string;
  @Prop({ required: true }) backgroundColor!: string;
  @Prop({ type: [Object], required: true }) strokes!: Array<Record<string, unknown>>;
  @Prop({ required: true, maxlength: 64 }) clientDrawingId!: string;
  @Prop({ required: true, enum: ['pending', 'delivered'], default: 'pending' })
  deliveryStatus!: DrawingStatus;
  @Prop({ type: Date }) deliveredAt?: Date;
  @Prop({ type: Date }) openedAt?: Date;
  @Prop({ type: Date }) dismissedAt?: Date;
}

export const DrawingSchema = SchemaFactory.createForClass(Drawing);
DrawingSchema.index({ coupleId: 1, createdAt: -1, _id: -1 });
DrawingSchema.index({ coupleId: 1, senderUserId: 1, clientDrawingId: 1 }, { unique: true });
