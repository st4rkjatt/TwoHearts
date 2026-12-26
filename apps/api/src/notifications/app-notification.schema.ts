import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type AppNotificationDocument = HydratedDocument<AppNotification>;
export type AppNotificationKind =
  'drawing' | 'love-note' | 'chat' | 'reaction' | 'pairing' | 'mood' | 'interaction';
export type AppNotificationFilter = 'all' | 'unread' | 'drawing' | 'notes' | 'moods' | 'partner';
export type AppNotificationTargetRoute = '/drawing' | '/chat' | '/home' | '/pairing';

@Schema({ collection: 'app_notifications', timestamps: true })
export class AppNotification {
  @Prop({ required: true, index: true }) userId!: string;
  @Prop({ required: true }) coupleId!: string;
  @Prop({ required: true }) actorUserId!: string;
  @Prop({
    required: true,
    enum: ['drawing', 'love-note', 'chat', 'reaction', 'pairing', 'mood', 'interaction'],
  })
  kind!: AppNotificationKind;
  @Prop({ required: true, maxlength: 120 }) title!: string;
  @Prop({ required: true, maxlength: 200 }) body!: string;
  @Prop({ required: true, enum: ['/drawing', '/chat', '/home', '/pairing'] })
  targetRoute!: AppNotificationTargetRoute;
  @Prop({ type: Object, default: {} }) targetParams!: Record<string, string>;
  @Prop({ type: String }) entityId?: string;
  @Prop({ required: true, maxlength: 160 }) dedupeKey!: string;
  @Prop({ type: Date }) readAt?: Date;
}

export const AppNotificationSchema = SchemaFactory.createForClass(AppNotification);
AppNotificationSchema.index({ userId: 1, createdAt: -1, _id: -1 });
AppNotificationSchema.index({ userId: 1, readAt: 1, createdAt: -1 });
AppNotificationSchema.index({ userId: 1, entityId: 1 });
AppNotificationSchema.index({ userId: 1, dedupeKey: 1 }, { unique: true });
