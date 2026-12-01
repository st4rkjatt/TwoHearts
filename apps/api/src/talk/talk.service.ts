import { ForbiddenException, Inject, Injectable, OnModuleInit } from '@nestjs/common';

import { AuthenticatedRequestUser } from '../auth/auth.types';
import { CouplesService } from '../couples/couples.service';
import { type LivingRoomId } from '../users/rooms';
import { UsersService } from '../users/users.service';
import { type AvatarLook } from '../users/wardrobe';
import { TalkPresence, TalkPresenceService } from './talk-presence.service';
import { TALK_SESSIONS_REPOSITORY, TalkSessionsRepository } from './talk-sessions.repository';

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
  me: TalkMember;
  partner: TalkMember & { presence: TalkPresence };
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
    const couple = await this.couplesService.getMyCouple(user);
    if (couple?.status !== 'connected' || couple.memberCount !== 2 || !couple.partner) {
      throw new ForbiddenException('Connect with your partner to open Talk');
    }
    const [me, session, presence] = await Promise.all([
      this.usersService.findById(user.id),
      this.sessions.ensure(couple.id),
      this.presence.presenceOf(couple.partner.id, couple.id),
    ]);
    return {
      coupleId: couple.id,
      version: session.version,
      serverNow: new Date().toISOString(),
      me: toTalkMember(me),
      partner: { ...toTalkMember(couple.partner), presence },
    };
  }
}
