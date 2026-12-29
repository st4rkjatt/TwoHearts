import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
} from '@nestjs/websockets';
import { Optional } from '@nestjs/common';
import type { Server, Socket } from 'socket.io';

import { CouplesService } from '../couples/couples.service';
import { PairMetrics } from '../metrics/pair-metrics';
import { MessageRateLimiter } from '../messages/message-rate-limiter';
import { socketOptions } from '../messages/socket-origin';
import { userRoom } from '../messages/socket-rooms';
import { parseTalkAction, TalkActionInput } from './talk-actions';
import { parseKeepFeeling, parseSetFeeling } from './talk-feelings';
import { parseFight } from './talk-fights';
import { parseAnswerMoment, parseAskMoment, parsePlayMoment } from './talk-moments';
import { parseSetPosture } from './talk-postures';
import { parsePickUpFlower, parseSendFlower } from './talk-flowers';
import {
  ENDED_GRACE_MS,
  OFFLINE_GRACE_MS,
  TalkPresence,
  TalkPresenceService,
} from './talk-presence.service';
import { TalkActionResult, TalkCall, TalkService } from './talk.service';
import { parseVisitAction, parseVisitAnswer } from './talk-visits';

// MessagesGateway checks the login token for every socket and sets userId.
type TalkSocket = Socket & {
  data: {
    userId?: string;
    activeTalkCoupleId?: string;
    appInBackground?: boolean;
    talkQueue?: Promise<unknown>;
  };
};

type JoinReply =
  | { ok: true; coupleId: string; partner: TalkPresence; serverNow: string }
  | { ok: false; code: 'NOT_SIGNED_IN' | 'NOT_CONNECTED' };

type HereReply = {
  ok: boolean;
  coupleId?: string;
  partnerId?: string;
  partner?: TalkPresence;
  serverNow?: string;
};

type ActionReply =
  | { ok: true; version: number; serverNow: string }
  | { ok: false; code: 'NOT_SIGNED_IN' | 'BAD_REQUEST' | 'TOO_FAST' | 'TRY_AGAIN' }
  | Extract<TalkActionResult, { ok: false }>;

const FEELINGS_PER_MINUTE = 30;
const TEASES_PER_MINUTE = 12;
const POSTURES_PER_MINUTE = 30;
const MOMENTS_PER_MINUTE = 40;
/** A fight sends how fast one taps a few times a second. */
const FIGHT_MOVES_PER_MINUTE = 240;
const FLOWER_ACTIONS_PER_MINUTE = 30;
const KNOCKS_PER_MINUTE = 10;
const VISIT_ACTIONS_PER_MINUTE = 60;

@WebSocketGateway(socketOptions)
export class TalkGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  constructor(
    private readonly couplesService: CouplesService,
    private readonly presence: TalkPresenceService,
    private readonly talk: TalkService,
    @Optional() private readonly metrics?: PairMetrics,
  ) {}

  private server?: Server;
  private readonly feelingLimit = new MessageRateLimiter(FEELINGS_PER_MINUTE, 60_000);
  private readonly teaseLimit = new MessageRateLimiter(TEASES_PER_MINUTE, 60_000);
  private readonly postureLimit = new MessageRateLimiter(POSTURES_PER_MINUTE, 60_000);
  private readonly momentLimit = new MessageRateLimiter(MOMENTS_PER_MINUTE, 60_000);
  private readonly fightLimit = new MessageRateLimiter(FIGHT_MOVES_PER_MINUTE, 60_000);
  private readonly flowerLimit = new MessageRateLimiter(FLOWER_ACTIONS_PER_MINUTE, 60_000);
  private readonly knockLimit = new MessageRateLimiter(KNOCKS_PER_MINUTE, 60_000);
  /** Apart from knocking: ending a moment must always be possible. */
  private readonly visitLimit = new MessageRateLimiter(VISIT_ACTIONS_PER_MINUTE, 60_000);

  afterInit(server: Server): void {
    this.server = server;
    this.presence.attach(server);
    // Out of Talk too long, a visit ends by itself (T5.8); both phones hear when that will be.
    this.presence.watch(async (userId, inTalk, at) => {
      const changed = await this.talk.noteWhereabouts(userId, inTalk, at);
      for (const member of changed?.members ?? []) {
        this.server?.to(userRoom(member)).emit('talk:state', changed?.state);
      }
    });
  }

  async handleConnection(client: TalkSocket): Promise<void> {
    const userId = client.data.userId;
    // A phone can come back online with the app still in the background.
    client.data.appInBackground = client.handshake?.auth?.active === false;
    // A failed lookup must not break the connection that chat and drawing use as well.
    if (userId && !client.data.appInBackground)
      await this.presence.connected(userId).catch(() => undefined);
  }

  handleDisconnect(client: TalkSocket, reason?: string): void {
    // A phone in the background said goodbye already.
    if (client.data.userId && !client.data.appInBackground) {
      this.presence.disconnected(
        client.data.userId,
        reason === 'ping timeout' ? ENDED_GRACE_MS : OFFLINE_GRACE_MS,
      );
    }
  }

  /** The app is on the screen or not, or its drawing canvas was opened or closed. */
  @SubscribeMessage('presence:here')
  here(@ConnectedSocket() client: TalkSocket, @MessageBody() body: unknown): Promise<HereReply> {
    return this.inOrder(client, async () => {
      const userId = client.data.userId;
      const active = (body as { active?: unknown } | null)?.active;
      if (!userId || typeof active !== 'boolean') return { ok: false };
      client.data.appInBackground = !active;
      await this.presence.moved(userId, active);
      const couple = await this.couplesService.getMyCouple({ id: userId, email: '' });
      if (couple?.status !== 'connected' || !couple.partner) return { ok: true };
      if (active) this.metrics?.opened(couple.id, userId);
      return {
        ok: true,
        coupleId: couple.id,
        partnerId: couple.partner.id,
        partner: await this.presence.presenceOf(couple.partner.id, couple.id),
        serverNow: new Date().toISOString(),
      };
    });
  }

  @SubscribeMessage('talk:join')
  join(@ConnectedSocket() client: TalkSocket): Promise<JoinReply> {
    return this.inOrder(client, async () => {
      const userId = client.data.userId;
      if (!userId) return { ok: false, code: 'NOT_SIGNED_IN' };
      const couple = await this.couplesService.getMyCouple({ id: userId, email: '' });
      if (couple?.status !== 'connected' || couple.memberCount !== 2 || !couple.partner) {
        client.data.activeTalkCoupleId = undefined;
        return { ok: false, code: 'NOT_CONNECTED' };
      }
      client.data.activeTalkCoupleId = couple.id;
      await this.presence.announce(userId);
      return {
        ok: true,
        coupleId: couple.id,
        partner: await this.presence.presenceOf(couple.partner.id, couple.id),
        serverNow: new Date().toISOString(),
      };
    });
  }

  @SubscribeMessage('talk:leave')
  leave(@ConnectedSocket() client: TalkSocket): Promise<{ ok: boolean }> {
    return this.inOrder(client, async () => {
      const userId = client.data.userId;
      if (!userId) return { ok: false };
      if (!client.data.activeTalkCoupleId) return { ok: true };
      client.data.activeTalkCoupleId = undefined;
      await this.presence.announce(userId);
      return { ok: true };
    });
  }

  /** Works from Home as well, so it does not ask for a talk:join first. */
  @SubscribeMessage('talk:feeling:set')
  async setFeeling(
    @ConnectedSocket() client: TalkSocket,
    @MessageBody() body: unknown,
  ): Promise<ActionReply> {
    const input = parseSetFeeling(body);
    const reply = await this.act(client, this.feelingLimit, input, (userId, action) =>
      this.talk.setFeeling(userId, action),
    );
    const { userId } = client.data;
    if (reply.ok && userId && input?.feeling) this.metrics?.gesture(input.coupleId, userId);
    return reply;
  }

  @SubscribeMessage('talk:feeling:keep')
  keepFeeling(
    @ConnectedSocket() client: TalkSocket,
    @MessageBody() body: unknown,
  ): Promise<ActionReply> {
    return this.act(client, this.feelingLimit, parseKeepFeeling(body), (userId, input) =>
      this.talk.keepFeeling(userId, input),
    );
  }

  /** Teasing the partner about their mood: their phone shows it for a moment, if it is open. */
  @SubscribeMessage('talk:feeling:tease')
  async tease(
    @ConnectedSocket() client: TalkSocket,
    @MessageBody() body: unknown,
  ): Promise<{ ok: boolean }> {
    const { userId } = client.data;
    const input = parseTalkAction(body);
    if (!userId || !input) return { ok: false };
    try {
      this.teaseLimit.assertAllowed(userId);
      const partnerId = await this.talk.tease(userId, input);
      if (!partnerId) return { ok: false };
      this.server?.to(userRoom(partnerId)).emit('talk:teased', {
        id: input.clientActionId,
        coupleId: input.coupleId,
        from: userId,
      });
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  /** Works from Home as well, as feelings do. */
  @SubscribeMessage('talk:posture:set')
  setPosture(
    @ConnectedSocket() client: TalkSocket,
    @MessageBody() body: unknown,
  ): Promise<ActionReply> {
    return this.act(client, this.postureLimit, parseSetPosture(body), (userId, input) =>
      this.talk.setPosture(userId, input),
    );
  }

  /** A smile, a wave, a dance: played on both phones (works from Home too). */
  @SubscribeMessage('talk:moment:play')
  playMoment(
    @ConnectedSocket() client: TalkSocket,
    @MessageBody() body: unknown,
  ): Promise<ActionReply> {
    return this.act(client, this.momentLimit, parsePlayMoment(body), (userId, input) =>
      this.talk.playMoment(userId, input),
    );
  }

  /** "Hug?": a Together moment waits for the other's yes before it plays on both phones. */
  @SubscribeMessage('talk:moment:ask')
  askMoment(
    @ConnectedSocket() client: TalkSocket,
    @MessageBody() body: unknown,
  ): Promise<ActionReply> {
    return this.act(client, this.momentLimit, parseAskMoment(body), (userId, input) =>
      this.talk.askMoment(userId, input),
    );
  }

  /** Accept or decline being asked; the asker may cancel. */
  @SubscribeMessage('talk:moment:answer')
  answerMoment(
    @ConnectedSocket() client: TalkSocket,
    @MessageBody() body: unknown,
  ): Promise<ActionReply> {
    return this.act(client, this.momentLimit, parseAnswerMoment(body), (userId, input) =>
      this.talk.answerMoment(userId, input),
    );
  }

  /** One move in a play fight, to both phones with the server's time: each sees the other's at once. */
  @SubscribeMessage('talk:fight')
  fight(
    @ConnectedSocket() client: TalkSocket,
    @MessageBody() body: unknown,
  ): Promise<{ ok: boolean }> {
    return this.inOrder(client, async () => {
      const { userId } = client.data;
      const input = parseFight(body);
      if (!userId || !input) return { ok: false };
      try {
        this.fightLimit.assertAllowed(userId);
        const sent = await this.talk.fight(userId, input);
        if (!sent) return { ok: false };
        for (const member of sent.members)
          this.server?.to(userRoom(member)).emit('talk:fight', sent.move);
        return { ok: true };
      } catch {
        return { ok: false };
      }
    });
  }

  @SubscribeMessage('talk:flower:send')
  async sendFlower(
    @ConnectedSocket() client: TalkSocket,
    @MessageBody() body: unknown,
  ): Promise<ActionReply> {
    const input = parseSendFlower(body);
    const reply = await this.act(client, this.flowerLimit, input, (userId, action) =>
      this.talk.sendFlower(userId, action),
    );
    const { userId } = client.data;
    // Afterwards: the rose is there whether or not anyone could be told.
    if (reply.ok && userId && input) {
      this.metrics?.gesture(input.coupleId, userId);
      void this.tellAboutFlower(userId, input);
    }
    return reply;
  }

  @SubscribeMessage('talk:flower:pickup')
  async pickUpFlower(
    @ConnectedSocket() client: TalkSocket,
    @MessageBody() body: unknown,
  ): Promise<ActionReply> {
    const input = parsePickUpFlower(body);
    const reply = await this.act(client, this.flowerLimit, input, (userId, action) =>
      this.talk.pickUpFlower(userId, action),
    );
    const { userId } = client.data;
    if (reply.ok && userId && input) void this.flowerIsSeen(userId, input.flowerId);
    return reply;
  }

  @SubscribeMessage('talk:visit:knock')
  async knock(
    @ConnectedSocket() client: TalkSocket,
    @MessageBody() body: unknown,
  ): Promise<ActionReply> {
    const input = parseTalkAction(body);
    const reply = await this.act(client, this.knockLimit, input, (userId, action) =>
      this.talk.knock(userId, action),
    );
    const { userId } = client.data;
    // Afterwards: the knock is at the door whether or not anyone could be told.
    if (reply.ok && userId && input) void this.tellAboutKnock(userId, input);
    return reply;
  }

  @SubscribeMessage('talk:visit:respond')
  async respond(
    @ConnectedSocket() client: TalkSocket,
    @MessageBody() body: unknown,
  ): Promise<ActionReply> {
    const input = parseVisitAnswer(body);
    const reply = await this.act(client, this.visitLimit, input, (userId, answer) =>
      this.talk.respond(userId, answer),
    );
    const { userId } = client.data;
    if (reply.ok && userId && input) void this.knockIsSeen(userId, input.visitId);
    return reply;
  }

  @SubscribeMessage('talk:visit:cancel')
  cancelKnock(
    @ConnectedSocket() client: TalkSocket,
    @MessageBody() body: unknown,
  ): Promise<ActionReply> {
    return this.act(client, this.visitLimit, parseVisitAction(body), (userId, input) =>
      this.talk.cancelKnock(userId, input),
    );
  }

  @SubscribeMessage('talk:visit:leave')
  leaveVisit(
    @ConnectedSocket() client: TalkSocket,
    @MessageBody() body: unknown,
  ): Promise<ActionReply> {
    return this.act(client, this.visitLimit, parseVisitAction(body), (userId, input) =>
      this.talk.leaveVisit(userId, input),
    );
  }

  /** To every open phone of the one who is called; an app from before this does not listen for it. */
  tellCalled({ recipientId, call }: TalkCall): void {
    this.server?.to(userRoom(recipientId)).emit('talk:called', call);
  }

  private async tellAboutFlower(userId: string, input: TalkActionInput): Promise<void> {
    try {
      const told = await this.talk.tellAboutFlower(userId, input);
      if (!told) return;
      const { notification, recipientId, unreadCount } = told;
      this.server
        ?.to(userRoom(recipientId))
        .emit('notification:created', { notification, unreadCount });
    } catch {
      // The rose waits in Talk all the same.
    }
  }

  private async tellAboutKnock(userId: string, input: TalkActionInput): Promise<void> {
    try {
      const told = await this.talk.tellAboutKnock(userId, input);
      if (!told) return;
      const { notification, recipientId, unreadCount } = told;
      this.server
        ?.to(userRoom(recipientId))
        .emit('notification:created', { notification, unreadCount });
    } catch {
      // The knock is at the door all the same.
    }
  }

  private async knockIsSeen(userId: string, entityId: string): Promise<void> {
    try {
      const seen = await this.talk.knockIsSeen(userId, entityId);
      if (seen) this.server?.to(userRoom(userId)).emit('notification:read', { entityId, ...seen });
    } catch {
      // Only the badge is late.
    }
  }

  private async flowerIsSeen(userId: string, entityId: string): Promise<void> {
    try {
      const seen = await this.talk.flowerIsSeen(userId, entityId);
      if (seen) this.server?.to(userRoom(userId)).emit('notification:read', { entityId, ...seen });
    } catch {
      // Only the badge is late.
    }
  }

  private act<Input>(
    client: TalkSocket,
    limit: MessageRateLimiter,
    input: Input | undefined,
    change: (userId: string, input: Input) => Promise<TalkActionResult>,
  ): Promise<ActionReply> {
    return this.inOrder(client, async () => {
      const userId = client.data.userId;
      if (!userId) return { ok: false, code: 'NOT_SIGNED_IN' };
      if (!input) return { ok: false, code: 'BAD_REQUEST' };
      try {
        limit.assertAllowed(userId);
      } catch {
        return { ok: false, code: 'TOO_FAST' };
      }
      try {
        const result = await change(userId, input);
        if (!result.ok) return result;
        for (const member of result.members) {
          this.server?.to(userRoom(member)).emit('talk:state', result.state);
        }
        return { ok: true, version: result.state.version, serverNow: result.state.serverNow };
      } catch {
        // The phone keeps it and asks again; the same action never counts twice.
        return { ok: false, code: 'TRY_AGAIN' };
      }
    });
  }

  /** Each step looks up the couple first, so without this a leave could be overtaken by a join. */
  private inOrder<T>(client: TalkSocket, step: () => Promise<T>): Promise<T> {
    const task = (client.data.talkQueue ?? Promise.resolve()).catch(() => undefined).then(step);
    client.data.talkQueue = task;
    return task;
  }
}
