import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type DrawingDocument = HydratedDocument<Drawing>;
export type DrawingStatus = 'pending' | 'delivered';
export type DrawingDeliveryChannel = 'socket' | 'fcm' | 'history_sync';
export type DrawingOverlayOutcome =
  'shown' | 'hidden_keyguard' | 'blocked_permission' | 'blocked_os' | 'not_attempted';
export type DrawingOpenSource = 'overlay' | 'notification' | 'pending_list' | 'history';
export type DrawingDismissSource = 'overlay' | 'notification';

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
  @Prop({ type: String, enum: ['socket', 'fcm', 'history_sync'] })
  deliveryChannel?: DrawingDeliveryChannel;
  @Prop({
    type: String,
    enum: ['shown', 'hidden_keyguard', 'blocked_permission', 'blocked_os', 'not_attempted'],
  })
  overlayOutcome?: DrawingOverlayOutcome;
  @Prop({ type: String, enum: ['overlay', 'notification', 'pending_list', 'history'] })
  openSource?: DrawingOpenSource;
  @Prop({ type: Number, default: 0 }) openCount!: number;
  /** Only inside the app: kept off the lock screen, and out of the push. */
  @Prop({ type: Boolean }) appOnly?: boolean;
  /** What the partner answered it with. */
  @Prop({ type: String, maxlength: 12 }) reaction?: string;
  @Prop({ type: Date }) reactedAt?: Date;
}

export const DrawingSchema = SchemaFactory.createForClass(Drawing);
DrawingSchema.index({ coupleId: 1, createdAt: -1, _id: -1 });
DrawingSchema.index({ coupleId: 1, deliveryStatus: 1, openedAt: 1, createdAt: -1 });
DrawingSchema.index({ coupleId: 1, senderUserId: 1, clientDrawingId: 1 }, { unique: true });
