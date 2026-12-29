import {
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  Post,
} from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsIn, IsMongoId, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

import {
  AccountDeletionService,
  DELETION_VIEWS,
  type DeletionView,
} from '../account-deletion/account-deletion.service';
import { AuthService } from '../auth/auth.service';
import { daysAgo, gather, PageDto, type Span, SPANS, trimmed } from '../common/paging';
import { DatabaseStatusService } from '../database/database.module';
import { CrashReportsService } from '../diagnostics/crash-reports';
import { FeedbackService } from '../feedback/feedback.service';
import { MAX_TEAM_TEXT } from '../notifications/app-notification.schema';
import { SafetyService } from '../safety/safety.service';
import { AdminActivity } from './admin-activity';
import type { CurrentAdminUser } from './admin-auth.service';
import { EmailDto } from './admin-auth.controller';
import { AdminPeopleService } from './admin-people.service';
import { may } from './admin-roles';
import { AdminOnly, CurrentAdmin } from './admin.guard';

export class PersonDto {
  @IsMongoId()
  userId!: string;
}
export class NoteDto {
  @Transform(trimmed) @IsString() @MinLength(3) @MaxLength(MAX_TEAM_TEXT) text!: string;
}
export class OneNoteDto extends PersonDto {
  @IsString() @MaxLength(64) noteId!: string;
}
const PEOPLE_STATES = ['suspended', 'banned', 'switched-off'] as const;
export class PeopleQueryDto extends PageDto {
  @IsOptional() @IsIn(PEOPLE_STATES) state?: (typeof PEOPLE_STATES)[number];
  @IsOptional() @IsIn(SPANS) joined?: Span;
  @IsOptional() @IsIn([...SPANS, 'away']) active?: Span | 'away';
  /** Only who is on a phone that many accounts share. */
  @IsOptional() @IsIn(['shared']) phone?: 'shared';
}
export class DeletionQueryDto extends PageDto {
  @IsIn(DELETION_VIEWS) show!: DeletionView;
}
export class BanDto {
  @Transform(trimmed) @IsString() @MinLength(3) @MaxLength(300) reason!: string;
}
/** For how many days somebody can be suspended. For good is a ban, which has an address of its own. */
const LENGTHS = { 7: '1 week', 30: '1 month' } as const;
export class SuspendDto extends BanDto {
  @IsIn([7, 30]) days!: keyof typeof LENGTHS;
}

@Controller('admin/overview')
@AdminOnly('nothing')
export class AdminOverviewController {
  constructor(
    private readonly people: AdminPeopleService,
    private readonly deletion: AccountDeletionService,
    private readonly safety: SafetyService,
    private readonly crashes: CrashReportsService,
    private readonly feedback: FeedbackService,
    private readonly auth: AuthService,
    private readonly database: DatabaseStatusService,
  ) {}

  /** What waits for somebody, and only of what this role may open. */
  @Get()
  async today(@CurrentAdmin() { role }: CurrentAdminUser) {
    const [people, deletions, reports, lastDay, unread] = await Promise.all([
      this.people.counts(),
      this.deletion.waiting(),
      may(role, 'reports') ? this.safety.waiting() : undefined,
      this.crashes.countSince(daysAgo(1)),
      this.feedback.unread(),
    ]);
    return {
      success: true,
      data: {
        people,
        deletions,
        ...(reports ? { reports } : {}),
        crashes: { lastDay },
        feedback: { unread },
        server: {
          database: this.database.getStatus().status,
          letters: this.auth.sendsLetters,
          crashReports: this.crashes.isOn,
        },
      },
    };
  }
}

@Controller('admin/growth')
@AdminOnly('metrics')
export class AdminGrowthController {
  constructor(private readonly people: AdminPeopleService) {}
  @Get()
  async growth() {
    return { success: true, data: await this.people.growth() };
  }
}

@Controller('admin/users')
export class AdminPeopleController {
  constructor(
    private readonly people: AdminPeopleService,
    private readonly activity: AdminActivity,
  ) {}

  @Post('search')
  @HttpCode(200)
  @AdminOnly('users.read')
  async list(@CurrentAdmin() { role }: CurrentAdminUser, @Body() query: PeopleQueryDto) {
    const placesToo = may(role, 'users.places');
    if (query.phone && !placesToo) throw new ForbiddenException('Your role does not include this');
    return { success: true, data: await this.people.list(query, placesToo) };
  }

  /** The same people as in the list, for a file. */
  @Post('export')
  @HttpCode(200)
  @AdminOnly('export')
  async export(
    @CurrentAdmin() { name, role }: CurrentAdminUser,
    @Body() { before, ...query }: PeopleQueryDto,
  ) {
    if (!before) await this.activity.note(name, 'exported', { detail: 'people' });
    const placesToo = may(role, 'users.places');
    const load = (from?: string) => this.people.list({ ...query, before: from }, placesToo);
    return { success: true, data: await gather(load, before) };
  }

  @Get(':userId/notes')
  @AdminOnly('users.act')
  async notes(@Param() { userId }: PersonDto) {
    return { success: true, data: await this.people.notesAbout(userId) };
  }

  @Post(':userId/notes')
  @HttpCode(200)
  @AdminOnly('users.act')
  async addNote(
    @CurrentAdmin() by: CurrentAdminUser,
    @Param() { userId }: PersonDto,
    @Body() { text }: NoteDto,
  ) {
    const notes = await this.activity.doing(by.name, 'note-added', { userId }, () =>
      this.people.addNote(userId, text, by.name),
    );
    return { success: true, data: notes };
  }

  @Delete(':userId/notes/:noteId')
  @AdminOnly('users.act')
  async removeNote(@CurrentAdmin() by: CurrentAdminUser, @Param() { userId, noteId }: OneNoteDto) {
    const notes = await this.activity.doing(by.name, 'note-removed', { userId }, () =>
      this.people.removeNote(userId, noteId),
    );
    return { success: true, data: notes };
  }

  @Post(':userId/warn')
  @HttpCode(200)
  @AdminOnly('users.act')
  async warn(
    @CurrentAdmin() by: CurrentAdminUser,
    @Param() { userId }: PersonDto,
    @Body() { text }: NoteDto,
  ) {
    const notes = await this.activity.doing(by.name, 'user-warned', { userId }, () =>
      this.people.warn(userId, text, by.name),
    );
    return { success: true, data: notes };
  }

  @Get(':userId/places')
  @AdminOnly('users.places')
  async places(@Param() { userId }: PersonDto) {
    return { success: true, data: await this.people.placesOf(userId) };
  }

  @Get(':userId')
  @AdminOnly('users.read')
  async one(@Param() { userId }: PersonDto) {
    return { success: true, data: { person: await this.people.one(userId) } };
  }

  @Post(':userId/suspend')
  @HttpCode(200)
  @AdminOnly('users.act')
  async suspend(
    @CurrentAdmin() by: CurrentAdminUser,
    @Param() { userId }: PersonDto,
    @Body() { reason, days }: SuspendDto,
  ) {
    const detail = LENGTHS[days];
    const person = await this.activity.doing(by.name, 'user-suspended', { userId, detail }, () =>
      this.people.keepOut(userId, reason, days),
    );
    return { success: true, data: { person } };
  }

  @Post(':userId/ban')
  @HttpCode(200)
  @AdminOnly('users.act')
  async ban(
    @CurrentAdmin() by: CurrentAdminUser,
    @Param() { userId }: PersonDto,
    @Body() { reason }: BanDto,
  ) {
    const person = await this.activity.doing(by.name, 'user-banned', { userId }, () =>
      this.people.keepOut(userId, reason),
    );
    return { success: true, data: { person } };
  }

  /** Lets somebody back in, from a suspension or a ban. */

  @Post(':userId/lift')
  @HttpCode(200)
  @AdminOnly('users.act')
  async lift(@CurrentAdmin() by: CurrentAdminUser, @Param() { userId }: PersonDto) {
    const person = await this.activity.doing(by.name, 'suspension-lifted', { userId }, () =>
      this.people.lift(userId),
    );
    return { success: true, data: { person } };
  }

  @Post(':userId/sign-out')
  @HttpCode(200)
  @AdminOnly('users.act')
  async signOut(@CurrentAdmin() by: CurrentAdminUser, @Param() { userId }: PersonDto) {
    await this.activity.doing(by.name, 'user-signed-out', { userId }, () =>
      this.people.signOut(userId),
    );
    return { success: true, data: {} };
  }

  @Post(':userId/password-letter')
  @HttpCode(200)
  @AdminOnly('users.act')
  async letter(@CurrentAdmin() by: CurrentAdminUser, @Param() { userId }: PersonDto) {
    await this.activity.doing(by.name, 'reset-mail-sent', { userId }, () =>
      this.people.sendLetter(userId),
    );
    return { success: true, data: {} };
  }
}

@Controller('admin/deletions')
export class AdminController {
  constructor(
    private readonly deletion: AccountDeletionService,
    private readonly activity: AdminActivity,
  ) {}

  @Post('search')
  @HttpCode(200)
  @AdminOnly('deletions.read')
  async list(@Body() query: DeletionQueryDto) {
    return { success: true, data: await this.deletion.list(query) };
  }

  /** For someone who wrote an email instead of asking in the app. */
  @Post()
  @HttpCode(200)
  @AdminOnly('deletions.switch-off')
  async add(@CurrentAdmin() by: CurrentAdminUser, @Body() { email }: EmailDto) {
    const request = await this.deletion.askedByEmail(email);
    await this.activity.note(by.name, 'deletion-added', { userId: request.userId });
    return { success: true, data: { request } };
  }

  @Post(':userId/switch-off')
  @HttpCode(200)
  @AdminOnly('deletions.switch-off')
  async switchOff(@CurrentAdmin() by: CurrentAdminUser, @Param() { userId }: PersonDto) {
    const request = await this.activity.doing(by.name, 'account-switched-off', { userId }, () =>
      this.deletion.switchOff(userId),
    );
    return { success: true, data: { request } };
  }

  /** For good, so the email of the account has to be typed. */
  @Post(':userId/delete')
  @HttpCode(200)
  @AdminOnly('deletions.erase')
  async erase(
    @CurrentAdmin() by: CurrentAdminUser,
    @Param() { userId }: PersonDto,
    @Body() { email }: EmailDto,
  ) {
    const asked = await this.deletion.of(userId);
    if (asked?.email && asked.email !== email) {
      throw new ConflictException('This is not the email of the account');
    }
    const request = await this.activity.doing(by.name, 'account-erased', { userId }, () =>
      this.deletion.erase(userId),
    );
    return { success: true, data: { request } };
  }
}
