import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { isValidObjectId } from 'mongoose';
import { isIP } from 'node:net';

import { AccountDeletionService } from '../account-deletion/account-deletion.service';
import { AccountEraser } from '../account-deletion/account-eraser';
import { AuthService } from '../auth/auth.service';
import { SignInPlaces } from '../auth/sign-in-places';
import { lastIndiaDays, startOfIndiaDay } from '../common/india-days';
import { mapPage } from '../common/paging';
import {
  COUPLES_REPOSITORY,
  type CouplesRepository,
  type StoredCouple,
} from '../couples/couples.repository';
import { MessagesGateway } from '../messages/messages.gateway';
import { SafetyService } from '../safety/safety.service';
import { isBanned, isSuspended } from '../users/suspension';
import {
  type ListedUser,
  type StoredUser,
  USERS_REPOSITORY,
  type UserSearch,
  type UsersRepository,
} from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { ADMIN_NOTES, type AdminNotes, type StoredNote } from './admin-notes';
import { ACTION_GROUPS, ADMIN_STORE, type AdminStore, type LineSearch } from './admin.store';
import { TeamLetters } from './team-letters';

const DAY_MS = 24 * 60 * 60 * 1000;

export type LineQuery = Omit<LineSearch, 'actions' | 'userIds'> & {
  about?: keyof typeof ACTION_GROUPS;
};
export type PeopleSearch = Omit<UserSearch, 'ids'> & { phone?: 'shared' };
export type PersonState = 'active' | 'suspended' | 'banned' | 'switched-off';

function stateOf(user: ListedUser, now: Date): PersonState {
  if (user.switchedOffAt) return 'switched-off';
  if (isBanned(user)) return 'banned';
  return isSuspended(user, now) ? 'suspended' : 'active';
}

/**
 * What the team may know about someone: who they are, whether they can sign in and whom they are
 * connected with. Never their messages, moods, drawings, birthday or city.
 */
@Injectable()
export class AdminPeopleService {
  constructor(
    @Inject(USERS_REPOSITORY) private readonly users: UsersRepository,
    private readonly people: UsersService,
    @Inject(COUPLES_REPOSITORY) private readonly couples: CouplesRepository,
    @Inject(ADMIN_STORE) private readonly store: AdminStore,
    private readonly auth: AuthService,
    private readonly deletion: AccountDeletionService,
    private readonly eraser: AccountEraser,
    private readonly gateway: MessagesGateway,
    private readonly safety: SafetyService,
    private readonly places: SignInPlaces,
    @Inject(ADMIN_NOTES) private readonly notes: AdminNotes,
    private readonly letters: TeamLetters,
  ) {}

  /** `placesToo`: whether the text may be an address too, which not everybody of the team may see. */
  async list({ phone, text, ...query }: PeopleSearch, placesToo: boolean) {
    const shared = phone && (await this.places.peopleOnShared());
    const there = placesToo && text && isIP(text) ? await this.places.peopleAt(text) : undefined;
    const ids = shared && there ? shared.filter((id) => there.includes(id)) : (shared ?? there);
    const search = { ...query, ...(ids ? { ids } : {}), ...(text && !there ? { text } : {}) };
    return mapPage(await this.users.search(search, new Date()), async (users) =>
      this.rows(users, await this.couples.connectedAmong(users.map(({ id }) => id))),
    );
  }

  /** From where they use the app, and who else is on the same phone. */
  async placesOf(id: string) {
    await this.known(id);
    const { places, samePhone, sameAddress } = await this.places.around(id);
    const others = await this.users.search({ ids: samePhone, total: true }, new Date());
    const now = new Date();
    return {
      on: this.places.isOn,
      places: places.map(({ ip, phone, build, joined, firstAt, lastAt }) => ({
        ip,
        // Enough to tell two phones apart.
        ...(phone ? { phone: phone.slice(0, 8) } : {}),
        ...(build ? { build } : {}),
        joined: joined === true,
        firstAt: firstAt.toISOString(),
        lastAt: lastAt.toISOString(),
      })),
      samePhone: {
        total: others.total ?? 0,
        people: others.items.map((user) => ({
          id: user.id,
          name: user.displayName,
          email: user.email,
          state: stateOf(user, now),
        })),
      },
      sameAddress,
    };
  }

  private async rows(users: ListedUser[], couples: StoredCouple[]) {
    const now = new Date();
    const partnerOf = new Map(
      couples.flatMap(({ userIds: [one, other] }) =>
        one && other
          ? [
              [one, other],
              [other, one],
            ]
          : [],
      ) as Array<[string, string]>,
    );
    const names = await this.people.namesOf([...partnerOf.values()]);
    return users.map((user) => {
      const partnerId = partnerOf.get(user.id);
      const state = stateOf(user, now);
      return {
        id: user.id,
        name: user.displayName,
        email: user.email,
        joinedAt: user.createdAt.toISOString(),
        state,
        ...(user.lastSeenAt ? { lastActiveAt: user.lastSeenAt.toISOString() } : {}),
        ...(state === 'suspended' && user.suspendedUntil
          ? { suspendedUntil: user.suspendedUntil.toISOString() }
          : {}),
        ...(partnerId
          ? { partner: { id: partnerId, name: names.get(partnerId) ?? 'Deleted account' } }
          : {}),
      };
    });
  }

  private async known(id: string): Promise<StoredUser> {
    // With a real database any other text would be an error of the database.
    const user =
      isValidObjectId(id) || !process.env.MONGO_URI ? await this.users.findById(id) : undefined;
    if (!user) throw new NotFoundException('This account does not exist');
    return user;
  }

  async one(id: string) {
    const user = await this.known(id);
    const couples = await this.couples.connectedAmong([id]);
    const [[row], deletion, reports] = await Promise.all([
      this.rows([user], couples),
      this.deletion.of(id),
      this.safety.countAbout(id),
    ]);
    return {
      ...row!,
      signIn: [
        ...(user.passwordHash ? ['password' as const] : []),
        ...(user.firebaseUid ? ['google' as const] : []),
      ],
      reports,
      canSendLetter: this.auth.sendsLetters && Boolean(user.passwordHash),
      ...(couples[0]?.connectedAt ? { connectedSince: couples[0].connectedAt.toISOString() } : {}),
      ...(row!.state === 'suspended' || row!.state === 'banned'
        ? {
            suspension: {
              since: user.suspendedAt!.toISOString(),
              ...(user.suspensionReason ? { reason: user.suspensionReason } : {}),
            },
          }
        : {}),
      ...(deletion ? { deletion } : {}),
    };
  }

  /** What the team wrote about them, and which warnings they have not read. */
  async notesAbout(userId: string) {
    const [notes, unread] = await Promise.all([
      this.notes.about(userId),
      this.letters.unreadWarnings(userId),
    ]);
    return {
      notes: notes.map(({ id, kind, text, by, at }) => ({
        ...{ id, kind, text, by },
        at: at.toISOString(),
        ...(kind === 'warning' ? { read: !unread.has(id) } : {}),
      })),
    };
  }

  private write(userId: string, kind: StoredNote['kind'], text: string, by: string) {
    return this.notes.add({ userId, kind, text, by, at: new Date() });
  }

  async addNote(userId: string, text: string, by: string) {
    await this.known(userId);
    await this.write(userId, 'note', text, by);
    return this.notesAbout(userId);
  }

  async removeNote(userId: string, id: string) {
    if (!(await this.notes.removeNote(id, userId))) {
      throw new NotFoundException('This note does not exist');
    }
    return this.notesAbout(userId);
  }

  /** They read it before they can go on in the app, and it stays written down here. */
  async warn(userId: string, text: string, by: string) {
    const user = await this.known(userId);
    if (user.switchedOffAt || isBanned(user)) {
      throw new ConflictException('This person cannot sign in and would never read it');
    }
    const { id } = await this.write(userId, 'warning', text, by);
    const title = 'A message from the Feelmii team';
    await this.letters.send(userId, { kind: 'warning', id, title, body: text });
    return this.notesAbout(userId);
  }

  /** Without days it is a ban: it lasts until somebody of the team lifts it. */
  async keepOut(id: string, reason: string, days?: number) {
    const user = await this.known(id);
    if (user.switchedOffAt) {
      throw new ConflictException(
        'This account is switched off already and waits for its deletion',
      );
    }
    const now = Date.now();
    await this.users.updateById(id, {
      suspendedAt: new Date(now),
      suspendedUntil: days ? new Date(now + days * DAY_MS) : undefined,
      suspensionReason: reason,
    });
    await this.signOut(id);
    return this.one(id);
  }

  async lift(id: string) {
    await this.known(id);
    await this.users.updateById(id, {
      suspendedAt: undefined,
      suspendedUntil: undefined,
      suspensionReason: undefined,
    });
    return this.one(id);
  }

  /** A pass a phone still holds runs out within 15 minutes; a new one it does not get. */
  async signOut(id: string): Promise<void> {
    await this.known(id);
    await this.users.updateById(id, {
      refreshTokenHash: undefined,
      refreshTokenExpiresAt: undefined,
    });
    await this.eraser.forgetPhones(id);
    this.gateway.disconnectUser(id);
  }

  async sendLetter(id: string): Promise<void> {
    const user = await this.known(id);
    if (!user.passwordHash) {
      throw new ConflictException('This person signs in with Google and has no password');
    }
    await this.auth.requestPasswordReset(user.email);
  }

  /** The text is somebody of the team, or whom it was about. */
  async activity({ text, about, ...query }: LineQuery) {
    const page = await this.store.lines({
      ...query,
      ...(about ? { actions: ACTION_GROUPS[about] } : {}),
      ...(text ? { text, userIds: await this.people.idsMatching(text) } : {}),
    });
    return mapPage(page, async (lines) => {
      const names = await this.people.namesOf(lines.flatMap(({ userId }) => userId ?? []));
      return lines.map(({ at, userId, ...line }) => ({
        ...line,
        at: at.toISOString(),
        ...(userId ? { userId, userName: names.get(userId) ?? 'Deleted account' } : {}),
      }));
    });
  }

  async counts() {
    const dayAgo = new Date(Date.now() - DAY_MS);
    const [total, joined, active, activeWeek, couples] = await Promise.all([
      this.users.count(),
      this.users.count({ joined: dayAgo }),
      this.users.count({ seen: dayAgo }),
      this.users.count({ seen: new Date(Date.now() - 7 * DAY_MS) }),
      this.couples.countConnected(),
    ]);
    return { total, joined, active, activeWeek, couples };
  }

  /** New accounts and new couples on each of the last 30 days. Who deleted their account is in no day. */
  async growth(now = new Date()) {
    const days = lastIndiaDays(30, now);
    const from = startOfIndiaDay(days[0]!);
    const [people, couples] = await Promise.all([
      this.users.joinedByDay(from),
      this.couples.connectedByDay(from),
    ]);
    return {
      days: days.map((day) => ({
        day,
        people: people.get(day) ?? 0,
        couples: couples.get(day) ?? 0,
      })),
    };
  }
}
