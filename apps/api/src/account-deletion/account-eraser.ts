import { Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, mongo } from 'mongoose';

import { FirebaseGoogleIdentity } from '../auth/firebase-google-identity';
import { CouplesService } from '../couples/couples.service';

/**
 * Every place the server keeps something, and what goes with an account. A new collection has to be
 * added here: account-eraser.spec.ts fails until it is.
 */
export const COLLECTIONS = {
  users: 'users',
  couples: 'couples',
  messages: 'messages',
  messageSeen: 'message_seen',
  chatKeys: 'chat_keys',
  drawings: 'drawings',
  moodDays: 'moodDays',
  talkSessions: 'talkSessions',
  notifications: 'app_notifications',
  phones: 'notification_devices',
  blocks: 'blocks',
  reports: 'safety_reports',
  pairMilestones: 'pair_milestones',
  doorHugs: 'door_hugs',
  dailyAnswers: 'daily_answers',
  feedback: 'feedback',
  signInPlaces: 'sign_in_places',
  adminNotes: 'admin_notes',
  /** Not erased: it names nobody. */
  crashes: 'crash_reports',
  /** Not erased: only how many people there were in an hour. */
  activeHours: 'active_hours',
  /** Not erased: the short record that it was asked and done. */
  requests: 'accountDeletionRequests',
  /** Not erased: the team's own accounts, and what they did, in which a person is only an id. */
  adminAccounts: 'admin_accounts',
  adminSessions: 'admin_sessions',
  adminActivity: 'admin_activity',
  adminDoor: 'admin_door',
  /** Not erased: they name nobody of the app. */
  adminAnnouncements: 'admin_announcements',
  adminSettings: 'admin_settings',
} as const;

@Injectable()
export class AccountEraser {
  constructor(
    private readonly couples: CouplesService,
    private readonly google: FirebaseGoogleIdentity,
    @Optional()
    @InjectConnection('DATABASE_CONNECTION')
    private readonly connection?: Connection,
  ) {}

  private get db() {
    if (!this.connection?.db) throw new ServiceUnavailableException('No database is connected');
    return this.connection.db;
  }

  /** From here on nothing is pushed to the person's phones. */
  async forgetPhones(userId: string): Promise<void> {
    await this.db.collection(COLLECTIONS.phones).deleteMany({ userId });
  }

  /**
   * Everything the privacy policy names. What the partner sent stays. The user goes last, so that
   * after a failure half way the same call can be made again and finishes the rest.
   */
  async erase(userId: string): Promise<void> {
    const { db } = this;
    const _id = new mongo.ObjectId(userId);
    const user = await db
      .collection(COLLECTIONS.users)
      .findOne({ _id }, { projection: { firebaseUid: 1 } });

    // The usual end of a couple first: it tells the partner's phone and frees them for someone new.
    if (user && (await this.couples.getMyCouple({ id: userId, email: '' }))) {
      await this.couples.unpair({ id: userId, email: '' });
    }
    const couples = db.collection(COLLECTIONS.couples);
    const coupleIds = (
      await couples.find({ userIds: userId }, { projection: { _id: 1 } }).toArray()
    ).map((couple) => couple._id.toString());

    const messages = db.collection(COLLECTIONS.messages);
    const files = new mongo.GridFSBucket(db, { bucketName: 'messageFiles' });
    const withFile = messages.find(
      { senderUserId: userId, 'attachment.fileId': { $exists: true } },
      { projection: { 'attachment.fileId': 1 } },
    );
    for await (const message of withFile) {
      await files.delete(new mongo.ObjectId(String(message.attachment.fileId))).catch((error) => {
        // Gone already.
        if (!/File not found/i.test(String(error?.message))) throw error;
      });
    }
    await messages.deleteMany({ senderUserId: userId });
    // Their marks on what the partner sent.
    await messages.updateMany({ 'reactions.userId': userId }, {
      $pull: { reactions: { userId } },
    } as object);
    await messages.updateMany({ hiddenFor: userId }, { $pull: { hiddenFor: userId } } as object);

    await Promise.all([
      db.collection(COLLECTIONS.messageSeen).deleteMany({ userId }),
      db.collection(COLLECTIONS.chatKeys).deleteMany({ userId }),
      db.collection(COLLECTIONS.drawings).deleteMany({ senderUserId: userId }),
      db.collection(COLLECTIONS.moodDays).deleteMany({ userId }),
      db.collection(COLLECTIONS.doorHugs).deleteMany({ coupleId: { $in: coupleIds } }),
      db.collection(COLLECTIONS.dailyAnswers).deleteMany({ userId }),
      db.collection(COLLECTIONS.feedback).deleteMany({ userId }),
      db.collection(COLLECTIONS.signInPlaces).deleteMany({ userId }),
      db.collection(COLLECTIONS.adminNotes).deleteMany({ userId }),
      db.collection(COLLECTIONS.talkSessions).deleteMany({ coupleId: { $in: coupleIds } }),
      // The partner's inbox too: those lines say what this person sent.
      db
        .collection(COLLECTIONS.notifications)
        .deleteMany({ $or: [{ userId }, { actorUserId: userId }] }),
      this.forgetPhones(userId),
      db
        .collection(COLLECTIONS.blocks)
        .deleteMany({ $or: [{ blockerUserId: userId }, { blockedUserId: userId }] }),
      db.collection(COLLECTIONS.reports).deleteMany({ reporterUserId: userId }),
      db
        .collection(COLLECTIONS.pairMilestones)
        .deleteMany({ $or: [{ inviterId: userId }, { coupleId: { $in: coupleIds } }] }),
      // What others reported about them stays until it was looked at; after that only the fact does.
      db
        .collection(COLLECTIONS.reports)
        .updateMany(
          { reportedUserId: userId, status: { $in: ['resolved', 'dismissed'] } },
          { $set: { messages: [] }, $unset: { details: 1 } },
        ),
      couples.updateMany({ 'joinRequest.userId': userId }, { $unset: { joinRequest: 1 } }),
      couples.updateMany({ declinedUserIds: userId }, {
        $pull: { declinedUserIds: userId },
      } as object),
    ]);
    await couples.deleteMany({ userIds: userId });

    if (user?.firebaseUid) await this.google.remove(String(user.firebaseUid));
    await db.collection(COLLECTIONS.users).deleteOne({ _id });
  }
}
