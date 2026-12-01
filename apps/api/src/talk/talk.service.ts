import { ForbiddenException, Inject, Injectable, OnModuleInit } from '@nestjs/common';

import { AuthenticatedRequestUser } from '../auth/auth.types';
import { CouplesService } from '../couples/couples.service';
import { type LivingRoomId } from '../users/rooms';
import { UsersService } from '../users/users.service';
import { type AvatarLook } from '../users/wardrobe';
import {
  FEELING_LIFETIME_MS,
  PublicTalkFeeling,
  SetFeelingInput,
  toPublicFeeling,
} from './talk-feelings';
import { TalkPresence, TalkPresenceService } from './talk-presence.service';
import {
  StoredTalkSession,
  TALK_SESSIONS_REPOSITORY,
  TalkSessionsRepository,
} from './talk-sessions.repository';

export interface TalkMember {
  id: string;
  displayName: string;
  avatarLook?: AvatarLook;
  livingRoomId?: LivingRoomId;
}

export interface PublicTalkSession {
  coupleId: string;
  version: number;
  /** Server clock, so both phones can play a moment from the same point. */
  serverNow: string;
  me: TalkMember & { feeling?: PublicTalkFeeling };
  partner: TalkMember & { feeling?: PublicTalkFeeling; presence: TalkPresence };
}

/** What changes while both are there. The same for both phones; an older version is ignored. */
export interface PublicTalkState {
  coupleId: string;
  version: number;
  serverNow: string;
  /** By user id. Someone without a feeling is not listed. */
  feelings: Record<string, PublicTalkFeeling>;
}

export type SetFeelingResult =
  | { ok: true; state: PublicTalkState; members: string[] }
  | { ok: false; code: 'NOT_CONNECTED' | 'WRONG_COUPLE' };

function toPublicState(session: StoredTalkSession, now: Date): PublicTalkState {
  const feelings: Record<string, PublicTalkFeeling> = {};
  for (const [userId, value] of Object.entries(session.feelings)) {
    const feeling = toPublicFeeling(value, now);
    if (feeling) feelings[userId] = feeling;
  }
  return {
    coupleId: session.coupleId,
    version: session.version,
    serverNow: now.toISOString(),
    feelings,
  };
}

/** Only what Talk draws. The partner's email, city, dates and private mood never pass through. */
function toTalkMember(member: TalkMember): TalkMember {
  return {
    id: member.id,
    displayName: member.displayName,
    ...(member.avatarLook ? { avatarLook: member.avatarLook } : {}),
    ...(member.livingRoomId ? { livingRoomId: member.livingRoomId } : {}),
  };
}

@Injectable()
export class TalkService implements OnModuleInit {
  constructor(
    private readonly couplesService: CouplesService,
    private readonly usersService: UsersService,
    @Inject(TALK_SESSIONS_REPOSITORY) private readonly sessions: TalkSessionsRepository,
    private readonly presence: TalkPresenceService,
  ) {}

  onModuleInit(): void {
    this.couplesService.onUnpaired((coupleId) => this.sessions.remove(coupleId));
  }

  async getSession(user: AuthenticatedRequestUser): Promise<PublicTalkSession> {
    const couple = await this.connectedCouple(user.id);
    if (!couple) throw new ForbiddenException('Connect with your partner to open Talk');
    const [me, session, presence] = await Promise.all([
      this.usersService.findById(user.id),
      this.sessions.ensure(couple.id),
      this.presence.presenceOf(couple.partner.id, couple.id),
    ]);
    const { feelings, ...state } = toPublicState(session, new Date());
    const mine = feelings[me.id];
    const theirs = feelings[couple.partner.id];
    return {
      ...state,
      me: { ...toTalkMember(me), ...(mine ? { feeling: mine } : {}) },
      partner: {
        ...toTalkMember(couple.partner),
        ...(theirs ? { feeling: theirs } : {}),
        presence,
      },
    };
  }

  /** Choosing a feeling is sharing it: it goes to the partner of that couple and to nobody else. */
  async setFeeling(userId: string, input: SetFeelingInput): Promise<SetFeelingResult> {
    const couple = await this.connectedCouple(userId);
    if (!couple) return { ok: false, code: 'NOT_CONNECTED' };
    if (couple.id !== input.coupleId) return { ok: false, code: 'WRONG_COUPLE' };
    const since = new Date();
    await this.sessions.ensure(couple.id);
    const session = await this.sessions.setFeeling({
      coupleId: couple.id,
      userId,
      clientActionId: input.clientActionId,
      feeling: input.feeling
        ? {
            feeling: input.feeling,
            since,
            expiresAt: new Date(since.getTime() + FEELING_LIFETIME_MS),
          }
        : null,
    });
    // They may have unpaired meanwhile; then nothing is told, and nothing stays behind.
    if (!session || (await this.connectedCouple(userId))?.id !== couple.id) {
      await this.sessions.remove(couple.id);
      return { ok: false, code: 'NOT_CONNECTED' };
    }
    return {
      ok: true,
      state: toPublicState(session, new Date()),
      members: [userId, couple.partner.id],
    };
  }

  private async connectedCouple(userId: string) {
    const couple = await this.couplesService.getMyCouple({ id: userId, email: '' });
    if (couple?.status !== 'connected' || couple.memberCount !== 2 || !couple.partner) return null;
    return { ...couple, partner: couple.partner };
  }
}
