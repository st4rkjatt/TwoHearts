import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type CoupleDocument = HydratedDocument<Couple>;
export type CoupleStatus = 'pending' | 'connected' | 'unpaired';
export type CoupleInviteKind = 'legacy' | 'standard';
export type InviteSource = 'code' | 'link' | 'qr';

export interface CoupleJoinRequest {
  userId: string;
  requestedAt: Date;
  matchCode: string;
  matchEmoji: string;
  source: InviteSource;
  expiresAt: Date;
}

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

  @Prop({ type: String, enum: ['legacy', 'standard'], default: 'legacy' })
  inviteKind?: CoupleInviteKind;

  @Prop({ type: String, select: false })
  pairingCodeHash?: string;

  @Prop({ type: String, select: false })
  inviteTokenHash?: string;

  /**
   * When the whole invite ends and its record goes (the TTL index below): the latest of the code,
   * the link and a request that was made in time. What each of those is worth alone is beside it.
   */
  @Prop({ type: Date, select: false })
  pairingCodeExpiresAt?: Date;

  /** The code that is typed by hand. Missing on invites from before links lived longer. */
  @Prop({ type: Date, select: false })
  codeExpiresAt?: Date;

  @Prop({ type: Date, select: false })
  linkExpiresAt?: Date;

  @Prop({ type: Date, select: false })
  pairingCodeConsumedAt?: Date;

  @Prop({ type: Number, default: 0, select: false })
  inviteFailedAttempts?: number;

  @Prop({ type: [String], default: [], select: false })
  declinedUserIds?: string[];

  @Prop({ type: Object, select: false })
  joinRequest?: CoupleJoinRequest;

  @Prop({ type: Date })
  connectedAt?: Date;
}

export const CoupleSchema = SchemaFactory.createForClass(Couple);
CoupleSchema.index({ status: 1, userIds: 1 });
/** For the numbers of the team. */
CoupleSchema.index({ connectedAt: 1 }, { sparse: true });
CoupleSchema.index(
  { userIds: 1 },
  {
    name: 'one_active_couple_per_user',
    unique: true,
    partialFilterExpression: { status: { $in: ['pending', 'connected'] } },
  },
);
CoupleSchema.index(
  { pairingCodeHash: 1 },
  {
    name: 'pending_pairing_code',
    unique: true,
    partialFilterExpression: { status: 'pending', pairingCodeHash: { $type: 'string' } },
  },
);
CoupleSchema.index(
  { inviteTokenHash: 1 },
  {
    name: 'pending_invite_token',
    unique: true,
    partialFilterExpression: { status: 'pending', inviteTokenHash: { $type: 'string' } },
  },
);
CoupleSchema.index({ 'joinRequest.userId': 1, status: 1 });
CoupleSchema.index(
  { pairingCodeExpiresAt: 1 },
  {
    name: 'expired_invites',
    expireAfterSeconds: 0,
    partialFilterExpression: { status: 'pending' },
  },
);
