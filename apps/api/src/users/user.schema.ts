import { livingRoomIds, type LivingRoomId } from './rooms';
import { avatarLooks, type AvatarLook } from './wardrobe';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type UserDocument = HydratedDocument<User>;

@Schema({ collection: 'users', timestamps: true })
export class User {
  @Prop({ required: true, lowercase: true, trim: true })
  email!: string;

  @Prop({ required: true, select: false })
  passwordHash!: string;

  @Prop({ required: true, trim: true, minlength: 1, maxlength: 80 })
  displayName!: string;

  @Prop({ required: true, trim: true, maxlength: 80 })
  city!: string;

  @Prop({ type: String, enum: [...avatarLooks] })
  avatarLook?: AvatarLook;

  @Prop({ type: String, enum: [...livingRoomIds] })
  livingRoomId?: LivingRoomId;

  @Prop({ type: String })
  dateOfBirth?: string;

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

  @Prop({ type: String, select: false, index: true })
  coupleId?: string;

  @Prop({ type: String, select: false })
  refreshTokenHash?: string;

  @Prop({ type: Date, select: false })
  refreshTokenExpiresAt?: Date;

  @Prop({ type: String, select: false })
  passwordResetTokenHash?: string;

  @Prop({ type: Date, select: false })
  passwordResetExpiresAt?: Date;
}

export const UserSchema = SchemaFactory.createForClass(User);
UserSchema.index({ email: 1 }, { unique: true });
