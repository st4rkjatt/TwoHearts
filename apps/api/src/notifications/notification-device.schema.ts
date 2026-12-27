import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, SchemaTypes } from 'mongoose';

import type { AlertChoices } from './push-alerts';

export type NotificationDeviceDocument = HydratedDocument<NotificationDevice>;

@Schema({ collection: 'notification_devices', timestamps: true })
export class NotificationDevice {
  @Prop({ required: true, index: true }) userId!: string;
  @Prop({ required: true, select: false }) token!: string;
  @Prop({ required: true, unique: true, select: false }) tokenHash!: string;
  @Prop({ required: true, unique: true }) installationId!: string;
  @Prop({ required: true, default: false }) overlayOptIn!: boolean;
  @Prop({ required: true, default: false }) notificationOptIn!: boolean;
  @Prop({ default: false }) wallpaperOptIn?: boolean;
  @Prop({ required: true, default: false }) notificationsEnabled!: boolean;
  /** Which kinds may ring here, and the quiet hours. Missing for an older app. */
  @Prop({ type: SchemaTypes.Mixed }) choices?: AlertChoices;
  @Prop({ type: String, select: false }) overlayActionSecretHash?: string;
}

export const NotificationDeviceSchema = SchemaFactory.createForClass(NotificationDevice);
NotificationDeviceSchema.index({ userId: 1, updatedAt: -1 });
