import { Injectable } from '@nestjs/common';
import { InjectModel, Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { isValidObjectId, Model } from 'mongoose';
import { randomUUID } from 'node:crypto';

import { MAX_TEAM_TEXT } from '../notifications/app-notification.schema';

export const ADMIN_NOTES = Symbol('ADMIN_NOTES');
const SHOWN = 50;

/** What the team wrote about somebody for itself, and every warning sent to them. Goes with the account. */
@Schema({ collection: 'admin_notes' })
export class AdminNote {
  @Prop({ required: true }) userId!: string;
  @Prop({ type: String, required: true, enum: ['note', 'warning'] }) kind!: 'note' | 'warning';
  @Prop({ required: true, maxlength: MAX_TEAM_TEXT }) text!: string;
  @Prop({ required: true, maxlength: 80 }) by!: string;
  @Prop({ type: Date, required: true }) at!: Date;
}
export const AdminNoteSchema = SchemaFactory.createForClass(AdminNote);
AdminNoteSchema.index({ userId: 1, _id: -1 });

export type NewNote = Omit<AdminNote, never>;
export type StoredNote = NewNote & { id: string };

export interface AdminNotes {
  add(note: NewNote): Promise<StoredNote>;
  /** The newest first. */
  about(userId: string): Promise<StoredNote[]>;
  /** Only a note: a warning was sent, and that stays written down. */
  removeNote(id: string, userId: string): Promise<boolean>;
}

@Injectable()
export class InMemoryAdminNotes implements AdminNotes {
  private notes: StoredNote[] = [];
  async add(note: NewNote) {
    const stored = { ...note, id: randomUUID() };
    this.notes.unshift(stored);
    return stored;
  }
  async about(userId: string) {
    return this.notes.filter((note) => note.userId === userId).slice(0, SHOWN);
  }
  async removeNote(id: string, userId: string) {
    const before = this.notes.length;
    this.notes = this.notes.filter(
      (note) => !(note.id === id && note.userId === userId && note.kind === 'note'),
    );
    return this.notes.length < before;
  }
}

const toStored = ({ _id, userId, kind, text, by, at }: AdminNote & { _id: unknown }) => ({
  id: String(_id),
  ...{ userId, kind, text, by, at },
});

@Injectable()
export class MongoAdminNotes implements AdminNotes {
  constructor(
    @InjectModel(AdminNote.name, 'DATABASE_CONNECTION') private readonly model: Model<AdminNote>,
  ) {}
  async add(note: NewNote) {
    return toStored((await this.model.create(note)).toObject());
  }
  async about(userId: string) {
    const values = await this.model.find({ userId }).sort({ _id: -1 }).limit(SHOWN).lean().exec();
    return values.map(toStored);
  }
  async removeNote(id: string, userId: string) {
    if (!isValidObjectId(id)) return false;
    const { deletedCount } = await this.model.deleteOne({ _id: id, userId, kind: 'note' }).exec();
    return deletedCount > 0;
  }
}
