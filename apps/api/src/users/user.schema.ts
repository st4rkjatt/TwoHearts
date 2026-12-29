import { livingRoomIds, type LivingRoomId } from './rooms';
import { stageCharacterIds, type StageCharacterId } from './stage-character';
import { avatarLooks, type AvatarLook } from './wardrobe';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type UserDocument = HydratedDocument<User>;

@Schema({ collection: 'users', timestamps: true })
export class User {
  @Prop({ required: true, lowercase: true, trim: true })
  email!: string;

  @Prop({ type: String, select: false })
  passwordHash?: string;

  @Prop({ type: String, select: false })
  firebaseUid?: string;

  @Prop({ required: true, trim: true, minlength: 1, maxlength: 80 })
  displayName!: string;

  @Prop({ type: String, default: '', trim: true, maxlength: 80 })
  city!: string;

  @Prop({ type: String, enum: ['Male', 'Female'] })
  sex?: 'Male' | 'Female';

  @Prop({ type: String, enum: [...avatarLooks] })
  avatarLook?: AvatarLook;

  /** The character the Unity stage shows (shared catalog). Older apps still read avatarLook. */
  @Prop({ type: String, enum: [...stageCharacterIds] })
  characterId?: StageCharacterId;

  @Prop({ type: String, maxlength: 40 })
  outfitId?: string;

  @Prop({ type: String, enum: [...livingRoomIds] })
  livingRoomId?: LivingRoomId;

  @Prop({ type: String })
  dateOfBirth?: string;

  @Prop({ type: Number, min: 18, max: 80 })
  age?: number | null;

  @Prop({ type: String })
  relationshipStartDate?: string;

  @Prop({
    type: String,
    enum: ['romantic', 'happy', 'loved', 'calm', 'sad', 'playful', 'angry', 'missing'],
  })
  mood?: string;

  @Prop({ type: Boolean, default: false })
  shareMood!: boolean;

  @Prop({ type: Date })
  lastSeenAt?: Date;

  @Prop({ type: Boolean, default: true })
  shareLastSeen?: boolean;

  @Prop({ type: String, maxlength: 200 })
  profilePhotoId?: string;

  @Prop({ type: String, maxlength: 2048 })
  profilePhotoUrl?: string;

  @Prop({ type: String, select: false, index: true })
  coupleId?: string;

  /** Set when the account waits for its deletion: from then on nobody can sign in to it. */
  @Prop({ type: Date })
  switchedOffAt?: Date;

  /** Set by the team after a report. Without an end it stays until somebody lifts it. */
  @Prop({ type: Date })
  suspendedAt?: Date;

  @Prop({ type: Date })
  suspendedUntil?: Date;

  @Prop({ type: String, maxlength: 300 })
  suspensionReason?: string;

  /** Which wording of the terms they agreed to, and when. Missing on accounts from before. */
  @Prop({ type: String, maxlength: 20 })
  termsVersion?: string;

  @Prop({ type: Date })
  termsAcceptedAt?: Date;

  @Prop({ type: String, select: false })
  refreshTokenHash?: string;

  @Prop({ type: Date, select: false })
  refreshTokenExpiresAt?: Date;

  @Prop({ type: String, select: false, index: { sparse: true } })
  passwordResetTokenHash?: string;

  @Prop({ type: Date, select: false })
  passwordResetExpiresAt?: Date;
}

export const UserSchema = SchemaFactory.createForClass(User);
UserSchema.index({ email: 1 }, { unique: true });
UserSchema.index({ firebaseUid: 1 }, { unique: true, sparse: true });
// For the team's list of people: finding a name, who was there lately, and the few who cannot sign in.
UserSchema.index({ displayName: 1 });
UserSchema.index({ lastSeenAt: 1 });
UserSchema.index({ suspendedAt: 1 }, { sparse: true });
UserSchema.index({ switchedOffAt: 1 }, { sparse: true });
