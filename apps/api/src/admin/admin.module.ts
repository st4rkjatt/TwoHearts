import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { AccountDeletionModule } from '../account-deletion/account-deletion.module';
import { AuthModule } from '../auth/auth.module';
import { AuthRateLimiter } from '../auth/auth-rate-limiter';
import { Mailer } from '../common/mailer';
import { CouplesModule } from '../couples/couples.module';
import { DiagnosticsModule } from '../diagnostics/crash-reports';
import { FeedbackModule } from '../feedback/feedback.module';
import { MessagesModule } from '../messages/messages.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { SafetyModule } from '../safety/safety.module';
import { UsersModule } from '../users/users.module';
import { AdminActivity } from './admin-activity';
import {
  AdminActivityController,
  AdminAuthController,
  AdminTeamController,
} from './admin-auth.controller';
import { AdminAuthService } from './admin-auth.service';
import { AdminDoor } from './admin-door';
import { AdminNewsController } from './admin-news.controller';
import {
  ADMIN_NOTES,
  AdminNote,
  AdminNoteSchema,
  InMemoryAdminNotes,
  MongoAdminNotes,
} from './admin-notes';
import { AdminPeopleService } from './admin-people.service';
import { AdminServerController } from './admin-server.controller';
import {
  AdminController,
  AdminGrowthController,
  AdminOverviewController,
  AdminPeopleController,
} from './admin.controller';
import {
  ADMIN_STORE,
  AdminAccount,
  AdminAccountSchema,
  AdminActivityLine,
  AdminActivitySchema,
  AdminDoorAddress,
  AdminDoorAddressSchema,
  AdminSession,
  AdminSessionSchema,
  InMemoryAdminStore,
  MongoAdminStore,
} from './admin.store';
import {
  Announcement,
  ANNOUNCEMENTS,
  AnnouncementSchema,
  AnnouncementsService,
  InMemoryAnnouncements,
  MongoAnnouncements,
} from './announcements';
import {
  InMemoryReminder,
  MongoReminder,
  PartnerReminder,
  REMINDER_STORE,
  ReminderSetting,
  ReminderSettingSchema,
} from './partner-reminder';
import { TeamLetters } from './team-letters';

const withMongo = Boolean(process.env.MONGO_URI);

/** Who is in the team and may do what. Global: reports, crashes and counts guard their own addresses. */
@Global()
@Module({
  imports: withMongo
    ? [
        MongooseModule.forFeature(
          [
            { name: AdminAccount.name, schema: AdminAccountSchema },
            { name: AdminSession.name, schema: AdminSessionSchema },
            { name: AdminActivityLine.name, schema: AdminActivitySchema },
            { name: AdminDoorAddress.name, schema: AdminDoorAddressSchema },
          ],
          'DATABASE_CONNECTION',
        ),
      ]
    : [],
  providers: [
    { provide: ADMIN_STORE, useClass: withMongo ? MongoAdminStore : InMemoryAdminStore },
    AuthRateLimiter,
    Mailer,
    AdminActivity,
    AdminDoor,
    AdminAuthService,
  ],
  exports: [ADMIN_STORE, AdminActivity, AdminAuthService, AdminDoor],
})
export class AdminTeamModule {}

@Module({
  imports: [
    ...(withMongo
      ? [
          MongooseModule.forFeature(
            [
              { name: AdminNote.name, schema: AdminNoteSchema },
              { name: Announcement.name, schema: AnnouncementSchema },
              { name: ReminderSetting.name, schema: ReminderSettingSchema },
            ],
            'DATABASE_CONNECTION',
          ),
        ]
      : []),
    AdminTeamModule,
    AccountDeletionModule,
    AuthModule,
    CouplesModule,
    DiagnosticsModule,
    FeedbackModule,
    MessagesModule,
    NotificationsModule,
    SafetyModule,
    UsersModule,
  ],
  controllers: [
    AdminAuthController,
    AdminTeamController,
    AdminActivityController,
    AdminOverviewController,
    AdminGrowthController,
    AdminServerController,
    AdminNewsController,
    AdminPeopleController,
    AdminController,
  ],
  providers: [
    { provide: ADMIN_NOTES, useClass: withMongo ? MongoAdminNotes : InMemoryAdminNotes },
    { provide: ANNOUNCEMENTS, useClass: withMongo ? MongoAnnouncements : InMemoryAnnouncements },
    { provide: REMINDER_STORE, useClass: withMongo ? MongoReminder : InMemoryReminder },
    TeamLetters,
    AnnouncementsService,
    PartnerReminder,
    AdminPeopleService,
  ],
})
export class AdminModule {}
