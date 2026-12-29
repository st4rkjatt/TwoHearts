import { ForbiddenException, Inject, Injectable, OnModuleInit, Optional } from '@nestjs/common';

import { AuthenticatedRequestUser } from '../auth/auth.types';
import { CouplesService } from '../couples/couples.service';
import { NotificationsService } from '../notifications/notifications.service';
import { callTag } from '../notifications/push-alerts';
import { type LivingRoomId } from '../users/rooms';
import { UsersService } from '../users/users.service';
import { type AvatarLook } from '../users/wardrobe';
import { TalkActionInput } from './talk-actions';
import type { FightInput, PublicFightMove } from './talk-fights';
import {
  FEELING_LIFETIME_MS,
  KeepFeelingInput,
  KEPT_LIFETIME_MS,
  PublicTalkFeeling,
  SetFeelingInput,
  toPublicFeeling,
} from './talk-feelings';
import {
  AnswerMomentInput,
  AskMomentInput,
  PlayMomentInput,
  PublicTalkAsk,
  PublicTalkMoment,
  toPublicAsk,
  toPublicMoments,
} from './talk-moments';
import { SetPostureInput, toPublicPostures } from './talk-postures';
import {
  GIFTS,
  PickUpFlowerInput,
  PublicPickedUpFlower,
  PublicTalkFlower,
  SendFlowerInput,
  toPublicFlowers,
  toPublicPickUps,
} from './talk-flowers';
import { TalkPresence, TalkPresenceService } from './talk-presence.service';
import {
  ActionOutcome,
  StoredTalkSession,
  TALK_SESSIONS_REPOSITORY,
  TalkSessionsRepository,
} from './talk-sessions.repository';
import {
  cancel,
  knock,
  leave,
  PublicTalkVisit,
  respond,
  RespondInput,
  toPublicKnockAgain,
  leftByItself,
  toPublicVisit,
  VisitInput,
  VisitRefusal,
  VisitStep,
  Visiting,
} from './talk-visits';

export interface TalkMember {
  id: string;
  displayName: string;
  avatarLook?: AvatarLook;
  characterId?: string;
  outfitId?: string;
  livingRoomId?: LivingRoomId;
}

export interface PublicTalkSession {
  coupleId: string;
  version: number;
  /** Server clock, so both phones can play a moment from the same point. */
  serverNow: string;
  me: TalkMember & { feeling?: PublicTalkFeeling };
  partner: TalkMember & { feeling?: PublicTalkFeeling; presence: TalkPresence };
  flowers: PublicTalkState['flowers'];
  pickedUp: PublicTalkState['pickedUp'];
  postures?: PublicTalkState['postures'];
  moments?: PublicTalkState['moments'];
  ask?: PublicTalkState['ask'];
  visit: PublicTalkState['visit'];
  knockAgainAt: PublicTalkState['knockAgainAt'];
}

/** What changes while both are there. The same for both phones; an older version is ignored. */
export interface PublicTalkState {
  coupleId: string;
  version: number;
  serverNow: string;
  /** By user id. Someone without a feeling is not listed. */
  feelings: Record<string, PublicTalkFeeling>;
  /** The rose waiting for each person, by user id. */
  flowers: Record<string, PublicTalkFlower>;
  /** Roses picked up a moment ago, by user id. */
  pickedUp: Record<string, PublicPickedUpFlower>;
  /** Who stands or lies down, by user id; missing while everyone sits. */
  postures?: Record<string, 'stand' | 'lie' | 'chai' | 'work' | 'cook'>;
  /** Moments still playing (a smile, a wave), by user id; missing when none is. */
  moments?: Record<string, PublicTalkMoment>;
  /** Asking for a Together moment in the visit they are together in, or how that went; missing otherwise. */
  ask?: PublicTalkAsk;
  /** The visit that is going on, or ended a moment ago. */
  visit: PublicTalkVisit | null;
  /** Who was told "not now" and has to let it be until then, by user id. */
  knockAgainAt: Record<string, string>;
}

/** Pressed again within this time, it is the same call. The app shows its button again after as long. */
export const CALL_AGAIN_MS = 30_000;
export const CALL_LASTS_MS = 5 * 60_000;
const MAX_REMEMBERED_CALLS = 5000;
export type TalkCall = {
  recipientId: string;
  call: { coupleId: string; fromUserId: string; expiresAt: string };
};

export type TalkActionResult =
  | { ok: true; state: PublicTalkState; members: string[] }
  | { ok: false; code: 'NOT_CONNECTED' | 'WRONG_COUPLE' }
  /** With how it really is, so that phone can catch up. */
  | { ok: false; code: 'FLOWER_WAITING' | 'FLOWER_GONE' | VisitRefusal; state: PublicTalkState };

function toPublicState(session: StoredTalkSession, now: Date): PublicTalkState {
  const postures = toPublicPostures(session.postures);
  const visit = toPublicVisit(session.visit, now, session.awaySince);
  const moments = toPublicMoments(session.moments, now, visit);
  const ask = toPublicAsk(session.ask, now, visit?.state === 'together' ? visit.id : undefined);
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
    flowers: toPublicFlowers(session.flowers),
    pickedUp: toPublicPickUps(session.pickedUp, now),
    ...(Object.keys(postures).length > 0 ? { postures } : {}),
    ...(Object.keys(moments).length > 0 ? { moments } : {}),
    ...(ask ? { ask } : {}),
    visit,
    knockAgainAt: toPublicKnockAgain(session.knockAgainAt, now),
  };
}

/** Only what Talk draws. The partner's email, city, dates and private mood never pass through. */
function toTalkMember(member: TalkMember): TalkMember {
  return {
    id: member.id,
    displayName: member.displayName,
    ...(member.avatarLook ? { avatarLook: member.avatarLook } : {}),
    ...(member.characterId ? { characterId: member.characterId } : {}),
    ...(member.outfitId ? { outfitId: member.outfitId } : {}),
    ...(member.livingRoomId ? { livingRoomId: member.livingRoomId } : {}),
  };
}

@Injectable()
export class TalkService implements OnModuleInit {
  /** When each person last called their partner to Talk. */
  private readonly called = new Map<string, number>();

  constructor(
    private readonly couplesService: CouplesService,
    private readonly usersService: UsersService,
    @Inject(TALK_SESSIONS_REPOSITORY) private readonly sessions: TalkSessionsRepository,
    private readonly presence: TalkPresenceService,
    @Optional() private readonly notifications?: NotificationsService,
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

  /** Sitting, standing or lying down in one's Talk room: both phones draw it. */
  setPosture(userId: string, input: SetPostureInput): Promise<TalkActionResult> {
    return this.act(userId, input, async () => {
      const session = await this.sessions.setPosture({
        coupleId: input.coupleId,
        userId,
        clientActionId: input.clientActionId,
        posture: input.posture,
      });
      return session && { session, done: true };
    });
  }

  /** A short action on one's character, played on both phones. */
  playMoment(userId: string, input: PlayMomentInput): Promise<TalkActionResult> {
    return this.act(userId, input, () =>
      this.sessions.playMoment({
        coupleId: input.coupleId,
        userId,
        id: input.clientActionId,
        visitId: input.visitId,
        step: { play: { action: input.action, id: input.clientActionId, at: new Date() } },
      }),
    );
  }

  /** Asks the other to do a Together moment; it plays on both phones once they say yes. */
  askMoment(userId: string, input: AskMomentInput): Promise<TalkActionResult> {
    return this.act(userId, input, () =>
      this.sessions.playMoment({
        coupleId: input.coupleId,
        userId,
        id: input.clientActionId,
        visitId: input.visitId,
        step: { ask: { action: input.action, id: input.clientActionId, at: new Date() } },
      }),
    );
  }

  /** Yes (it plays now on both phones) or no to being asked; or, by the asker, taking it back. */
  answerMoment(userId: string, input: AnswerMomentInput): Promise<TalkActionResult> {
    return this.act(userId, input, () =>
      this.sessions.playMoment({
        coupleId: input.coupleId,
        userId,
        id: input.clientActionId,
        visitId: input.visitId,
        step: { answer: { askId: input.askId, reply: input.reply, at: new Date() } },
      }),
    );
  }

  /** Choosing a feeling is sharing it: it goes to the partner of that couple and to nobody else. */
  setFeeling(userId: string, input: SetFeelingInput): Promise<TalkActionResult> {
    return this.act(userId, input, async () => {
      const since = new Date();
      const session = await this.sessions.setFeeling({
        coupleId: input.coupleId,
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
      return session && { session, done: true };
    });
  }

  /** "Keep active": the feeling one has now stays until they take it away, or lasts its usual time again. */
  keepFeeling(userId: string, input: KeepFeelingInput): Promise<TalkActionResult> {
    return this.act(userId, input, async () => {
      const now = new Date();
      const session = await this.sessions.ensure(input.coupleId);
      const current = session.feelings[userId];
      if (!current || current.expiresAt <= now) return { session, done: true };
      const kept = await this.sessions.setFeeling({
        coupleId: input.coupleId,
        userId,
        clientActionId: input.clientActionId,
        // The same start, so nobody is told twice.
        feeling: {
          feeling: current.feeling,
          since: current.since,
          expiresAt: new Date(
            now.getTime() + (input.keep ? KEPT_LIFETIME_MS : FEELING_LIFETIME_MS),
          ),
          ...(input.keep ? { kept: true } : {}),
        },
      });
      return kept && { session: kept, done: true };
    });
  }

  /** Teasing the partner about the mood they are in. Nothing is kept: it is seen now or not at all. */
  async tease(userId: string, input: TalkActionInput): Promise<string | undefined> {
    const couple = await this.connectedCouple(userId);
    if (couple?.id !== input.coupleId) return undefined;
    const { feelings } = await this.sessions.ensure(couple.id);
    return toPublicFeeling(feelings[couple.partner.id], new Date()) && couple.partner.id;
  }

  /** A move in a play fight: only while the two are together on this visit. Nothing is kept. */
  async fight(
    userId: string,
    input: FightInput,
  ): Promise<{ members: string[]; move: PublicFightMove } | undefined> {
    const couple = await this.connectedCouple(userId);
    if (couple?.id !== input.coupleId) return undefined;
    const session = await this.sessions.ensure(couple.id);
    const at = new Date();
    const visit = toPublicVisit(session.visit, at, session.awaySince);
    if (visit?.id !== input.visitId || visit.state !== 'together') return undefined;
    const { clientActionId: id, fightId, coupleId, visitId, kind, move, amount } = input;
    return {
      members: [userId, couple.partner.id],
      move: {
        id,
        fightId,
        coupleId,
        visitId,
        kind,
        move,
        amount,
        from: userId,
        at: at.toISOString(),
      },
    };
  }

  /** A gift in the partner's delivery box. It waits there, however long they are away. */
  sendFlower(userId: string, input: SendFlowerInput): Promise<TalkActionResult> {
    return this.act(
      userId,
      input,
      (recipientId) =>
        this.sessions.sendFlower({
          coupleId: input.coupleId,
          recipientId,
          flower: { id: input.clientActionId, sentAt: new Date(), item: input.item },
        }),
      'FLOWER_WAITING',
    );
  }

  /** Only to someone who is not in Talk right now; there the rose itself tells. */
  async tellAboutFlower(
    userId: string,
    { clientActionId: flowerId, coupleId }: TalkActionInput,
  ): Promise<{ recipientId: string; notification: unknown; unreadCount: number } | undefined> {
    const couple = await this.connectedCouple(userId);
    if (!this.notifications || couple?.id !== coupleId) return undefined;
    const recipientId = couple.partner.id;
    if ((await this.presence.presenceOf(recipientId, coupleId)).state === 'in_talk') {
      return undefined;
    }
    // A send that comes again may be about a rose that was picked up long ago.
    const session = await this.sessions.ensure(coupleId);
    const flower = session.flowers[recipientId];
    if (flower?.id !== flowerId) return undefined;
    const told = await this.notifications.notifyRose({
      recipientUserId: recipientId,
      actorUserId: userId,
      coupleId,
      flowerId,
      what: GIFTS[flower.item ?? 'rose'],
    });
    if (!told.created) return undefined;
    void this.notifications
      .sendMoodCard(recipientId, {
        eventId: flowerId,
        coupleId,
        actionType: 'rose',
      })
      .catch(() => undefined);
    return { recipientId, notification: told.notification, unreadCount: told.unreadCount };
  }

  /** Only to someone who is not in Talk; there the knock at their door tells (T5.7). */
  async tellAboutKnock(
    userId: string,
    { clientActionId: visitId, coupleId }: TalkActionInput,
  ): Promise<{ recipientId: string; notification: unknown; unreadCount: number } | undefined> {
    const couple = await this.connectedCouple(userId);
    if (!this.notifications || couple?.id !== coupleId) return undefined;
    const recipientId = couple.partner.id;
    if ((await this.presence.presenceOf(recipientId, coupleId)).state === 'in_talk') {
      return undefined;
    }
    // A knock that comes again may have been answered, or let go, long ago.
    const session = await this.sessions.ensure(coupleId);
    const visit = toPublicVisit(session.visit, new Date(), session.awaySince);
    if (visit?.id !== visitId || visit.state !== 'knocking' || visit.host !== recipientId) {
      return undefined;
    }
    const told = await this.notifications.notifyKnock({
      recipientUserId: recipientId,
      actorUserId: userId,
      coupleId,
      visitId,
    });
    if (!told.created) return undefined;
    void this.notifications
      .sendMoodCard(recipientId, {
        eventId: visitId,
        coupleId,
        actionType: 'knock',
      })
      .catch(() => undefined);
    return { recipientId, notification: told.notification, unreadCount: told.unreadCount };
  }

  /**
   * "Come to Talk", to a partner who is not there: on their screen, and on their phone. Pressed again soon after,
   * or for someone who is in Talk already, it tells nobody.
   */
  async callPartner(userId: string, now = new Date()): Promise<TalkCall | undefined> {
    const couple = await this.connectedCouple(userId);
    if (!couple) throw new ForbiddenException('Connect with a partner first');
    const recipientId = couple.partner.id;
    if ((await this.presence.presenceOf(recipientId, couple.id)).state === 'in_talk') {
      return undefined;
    }
    // Nothing is waited for from here to where it is remembered: two at once are one call.
    if (now.getTime() - (this.called.get(userId) ?? 0) < CALL_AGAIN_MS) return undefined;
    this.called.delete(userId);
    this.called.set(userId, now.getTime());
    for (const oldest of this.called.keys()) {
      if (this.called.size <= MAX_REMEMBERED_CALLS) break;
      this.called.delete(oldest);
    }
    const expiresAt = new Date(now.getTime() + CALL_LASTS_MS);
    void this.notifications
      ?.sendAlertPush(recipientId, 'talk-call', {
        alertId: `call:${couple.id}:${now.getTime()}`,
        coupleId: couple.id,
        route: '/talk',
        tag: callTag(couple.id),
        expiresAt,
      })
      .catch(() => undefined);
    return {
      recipientId,
      call: { coupleId: couple.id, fromUserId: userId, expiresAt: expiresAt.toISOString() },
    };
  }

  /** Answered: nothing is left to read about the knock. */
  async knockIsSeen(userId: string, visitId: string): Promise<{ unreadCount: number } | undefined> {
    if (!this.notifications) return undefined;
    return { unreadCount: await this.notifications.markKnockNotificationRead(userId, visitId) };
  }

  /**
   * Someone left Talk (`inTalk` false, since `at`) or came back (T5.8). Written only while a knock
   * or visit goes on, or to clear an old mark; a visit then ends by itself AWAY_MS later.
   * Returns the new state for both of them, or nothing when nothing changed.
   */
  async noteWhereabouts(
    userId: string,
    inTalk: boolean,
    at: Date,
  ): Promise<{ members: string[]; state: PublicTalkState } | undefined> {
    const couple = await this.connectedCouple(userId);
    if (!couple) return undefined;
    const session = await this.sessions.ensure(couple.id);
    if (!inTalk) {
      const visit = toPublicVisit(session.visit, at, session.awaySince);
      if (!visit || !['knocking', 'entering', 'together'].includes(visit.state)) return undefined;
    }
    const ended = session.visit && leftByItself(session.visit, session.awaySince);
    if (inTalk && session.visit && ended && ended <= new Date()) {
      // It ended while they were away; that stays so once the mark is gone.
      const { id } = session.visit;
      await this.sessions.changeVisit({
        coupleId: couple.id,
        clientActionId: `ended-by-itself-${id}`.slice(0, 64),
        step: ({ knockAgainAt, visit }) =>
          visit?.id === id && !visit.leftAt
            ? { to: { visit: { ...visit, leftAt: ended }, knockAgainAt } }
            : { done: true },
      });
    }
    const changed = await this.sessions.noteAway(couple.id, userId, inTalk ? null : at);
    if (!changed) return undefined;
    return { members: [userId, couple.partner.id], state: toPublicState(changed, new Date()) };
  }

  /** Nothing is left to read about a rose that has been picked up. */
  async flowerIsSeen(
    userId: string,
    flowerId: string,
  ): Promise<{ unreadCount: number } | undefined> {
    if (!this.notifications) return undefined;
    return { unreadCount: await this.notifications.markRoseNotificationRead(userId, flowerId) };
  }

  pickUpFlower(userId: string, input: PickUpFlowerInput): Promise<TalkActionResult> {
    return this.act(
      userId,
      input,
      async () => {
        const waiting = (await this.sessions.ensure(input.coupleId)).flowers[userId];
        const item = waiting?.id === input.flowerId ? waiting.item : undefined;
        return this.sessions.pickUpFlower({
          ...input,
          userId,
          at: new Date(),
          ...(item ? { item } : {}),
        });
      },
      'FLOWER_GONE',
    );
  }

  /** At the partner's door. */
  knock(userId: string, input: TalkActionInput): Promise<TalkActionResult> {
    return this.visit(userId, input, (visiting, now, host) =>
      knock(visiting, { id: input.clientActionId, guest: userId, host, now }),
    );
  }

  respond(userId: string, input: RespondInput): Promise<TalkActionResult> {
    return this.visit(userId, input, (visiting, now) =>
      respond(visiting, { ...input, userId, now }),
    );
  }

  cancelKnock(userId: string, input: VisitInput): Promise<TalkActionResult> {
    return this.visit(userId, input, (visiting, now) =>
      cancel(visiting, { ...input, userId, now }),
    );
  }

  leaveVisit(userId: string, input: VisitInput): Promise<TalkActionResult> {
    return this.visit(userId, input, (visiting, now) => leave(visiting, { ...input, now }));
  }

  private visit(
    userId: string,
    input: TalkActionInput,
    step: (visiting: Visiting, now: Date, partnerId: string) => VisitStep,
  ): Promise<TalkActionResult> {
    const now = new Date();
    return this.act(userId, input, (partnerId) =>
      this.sessions.changeVisit({
        coupleId: input.coupleId,
        clientActionId: input.clientActionId,
        step: (visiting) => step(visiting, now, partnerId),
      }),
    );
  }

  /** Every change goes through here: only for that couple, and never after it has ended. */
  private async act(
    userId: string,
    { coupleId }: TalkActionInput,
    change: (partnerId: string) => Promise<ActionOutcome | undefined>,
    refused: 'FLOWER_WAITING' | 'FLOWER_GONE' = 'FLOWER_GONE',
  ): Promise<TalkActionResult> {
    const couple = await this.connectedCouple(userId);
    if (!couple) return { ok: false, code: 'NOT_CONNECTED' };
    if (couple.id !== coupleId) return { ok: false, code: 'WRONG_COUPLE' };
    await this.sessions.ensure(couple.id);
    const outcome = await change(couple.partner.id);
    // They may have unpaired meanwhile; then nothing is told, and nothing stays behind.
    if (!outcome || (await this.connectedCouple(userId))?.id !== couple.id) {
      await this.sessions.remove(couple.id);
      return { ok: false, code: 'NOT_CONNECTED' };
    }
    const state = toPublicState(outcome.session, new Date());
    if (!outcome.done) return { ok: false, code: outcome.refused ?? refused, state };
    return { ok: true, state, members: [userId, couple.partner.id] };
  }

  private async connectedCouple(userId: string) {
    const couple = await this.couplesService.getMyCouple({ id: userId, email: '' });
    if (couple?.status !== 'connected' || couple.memberCount !== 2 || !couple.partner) return null;
    return { ...couple, partner: couple.partner };
  }
}
