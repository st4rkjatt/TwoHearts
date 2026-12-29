import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/** The owner moves it on in the admin app. */
export const DELETION_STATUSES = ['requested', 'deactivated', 'deleted'] as const;
export type DeletionStatus = (typeof DELETION_STATUSES)[number];

/** Someone asked for their account to be deleted. One for each person. */
@Schema({ collection: 'accountDeletionRequests', timestamps: true })
export class AccountDeletionRequest {
  @Prop({ required: true, unique: true })
  userId!: string;

  /** So that the admin can see and answer who asked. Gone once the account is deleted. */
  @Prop({ type: String })
  email?: string;

  @Prop({ type: String, maxlength: 500 })
  reason?: string;

  @Prop({ type: String, required: true, enum: DELETION_STATUSES })
  status!: DeletionStatus;

  @Prop({ type: Date, required: true })
  requestedAt!: Date;

  /** Promised to the person and in the privacy policy, both counted from the request. */
  @Prop({ type: Date, required: true })
  deactivateBy!: Date;

  @Prop({ type: Date, required: true })
  deleteBy!: Date;

  @Prop({ type: Date })
  deactivatedAt?: Date;

  @Prop({ type: Date })
  deletedAt?: Date;
}

export const AccountDeletionRequestSchema = SchemaFactory.createForClass(AccountDeletionRequest);
AccountDeletionRequestSchema.index({ status: 1, _id: 1 });
