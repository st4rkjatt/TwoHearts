import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/** Only `requested` is written today; the admin panel moves it on. */
export const DELETION_STATUSES = ['requested', 'accepted', 'deactivated', 'deleted'] as const;
export type DeletionStatus = (typeof DELETION_STATUSES)[number];

/** Someone asked for their account to be deleted. One for each person. */
@Schema({ collection: 'accountDeletionRequests', timestamps: true })
export class AccountDeletionRequest {
  @Prop({ required: true, unique: true })
  userId!: string;

  /** So that the admin can see and answer who asked. */
  @Prop({ required: true })
  email!: string;

  @Prop({ type: String, maxlength: 500 })
  reason?: string;

  @Prop({ type: String, required: true, enum: DELETION_STATUSES, index: true })
  status!: DeletionStatus;

  @Prop({ type: Date, required: true })
  requestedAt!: Date;

  /** Promised to the person and in the privacy policy, both counted from the request. */
  @Prop({ type: Date, required: true })
  deactivateBy!: Date;

  @Prop({ type: Date, required: true })
  deleteBy!: Date;
}

export const AccountDeletionRequestSchema = SchemaFactory.createForClass(AccountDeletionRequest);
