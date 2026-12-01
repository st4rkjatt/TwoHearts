import {
  ConnectedSocket,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';

import { CouplesService } from '../couples/couples.service';
import { socketOptions } from '../messages/socket-origin';
import { TalkPresence, TalkPresenceService } from './talk-presence.service';

// MessagesGateway checks the login token for every socket and sets userId.
type TalkSocket = Socket & {
  data: { userId?: string; activeTalkCoupleId?: string; talkQueue?: Promise<unknown> };
};

type JoinReply =
  | { ok: true; coupleId: string; partner: TalkPresence; serverNow: string }
  | { ok: false; code: 'NOT_SIGNED_IN' | 'NOT_CONNECTED' };

@WebSocketGateway(socketOptions)
export class TalkGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  constructor(
    private readonly couplesService: CouplesService,
    private readonly presence: TalkPresenceService,
  ) {}

  afterInit(server: Server): void {
    this.presence.attach(server);
  }

  async handleConnection(client: TalkSocket): Promise<void> {
    const userId = client.data.userId;
    // A failed lookup must not break the connection that chat and drawing use as well.
    if (userId) await this.presence.connected(userId).catch(() => undefined);
  }

  handleDisconnect(client: TalkSocket): void {
    if (client.data.userId) this.presence.disconnected(client.data.userId);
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

  /** Each step looks up the couple first, so without this a leave could be overtaken by a join. */
  private inOrder<T>(client: TalkSocket, step: () => Promise<T>): Promise<T> {
    const task = (client.data.talkQueue ?? Promise.resolve()).catch(() => undefined).then(step);
    client.data.talkQueue = task;
    return task;
  }
}
