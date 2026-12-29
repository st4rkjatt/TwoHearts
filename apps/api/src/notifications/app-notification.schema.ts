import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type AppNotificationDocument = HydratedDocument<AppNotification>;
/** What the Feelmii team sends: a warning to one person, news to many, and "invite your partner". */
export const TEAM_KINDS = ['warning', 'news', 'nudge'] as const;
export type TeamKind = (typeof TEAM_KINDS)[number];
const KINDS = [
  'drawing',
  'love-note',
  'chat',
  'reaction',
  'pairing',
  'mood',
  'interaction',
  ...TEAM_KINDS,
] as const;
export type AppNotificationKind = (typeof KINDS)[number];
/** The longest text the team can send. What the app writes itself is far shorter. */
export const MAX_TEAM_TEXT = 500;
export type AppNotificationFilter = 'all' | 'unread' | 'drawing' | 'notes' | 'moods' | 'partner';
/** '/chat' is the page of love notes; the chat itself is in '/talk'. */
export type AppNotificationTargetRoute = '/drawing' | '/chat' | '/home' | '/pairing' | '/talk';

@Schema({ collection: 'app_notifications', timestamps: true })
export class AppNotification {
  @Prop({ required: true, index: true }) userId!: string;
  @Prop({ required: true }) coupleId!: string;
  @Prop({ required: true }) actorUserId!: string;
  @Prop({ type: String, required: true, enum: KINDS }) kind!: AppNotificationKind;
  @Prop({ required: true, maxlength: 120 }) title!: string;
  @Prop({ required: true, maxlength: MAX_TEAM_TEXT }) body!: string;
  @Prop({ required: true, enum: ['/drawing', '/chat', '/home', '/pairing', '/talk'] })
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
