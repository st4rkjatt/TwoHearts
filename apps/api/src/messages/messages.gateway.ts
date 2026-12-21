import { forwardRef, Inject, Injectable, Optional } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { randomUUID } from 'node:crypto';
import type { Server, Socket } from 'socket.io';

import { CouplesService } from '../couples/couples.service';
import { AuthTokenPayload } from '../auth/auth.types';
import { UsersService } from '../users/users.service';
import { StoredMessage } from './messages.repository';
import { socketOptions } from './socket-origin';
import { userRoom } from './socket-rooms';

export type ArenaActionType =
  | 'throw_pillow'
  | 'throw_paper_plane'
  | 'offer_coffee'
  | 'accept_makeup'
  | 'tap_foot'
  | 'hold_flag';

const VALID_ARENA_ACTIONS = new Set<ArenaActionType>([
  'throw_pillow',
  'throw_paper_plane',
  'offer_coffee',
  'accept_makeup',
  'tap_foot',
  'hold_flag',
]);

type ArenaActionMessage = {
  action?: unknown;
  clientActionId?: unknown;
};

type AuthenticatedSocket = Socket & {
  data: {
    userId?: string;
    presenceSocketId?: string;
    activeDrawingStreamId?: string;
    activeDrawingCoupleId?: string;
    drawingProtocol?: 1 | 2;
    drawingRepairWindow?: { until: number; count: number };
    activeArenaCoupleId?: string;
    drawingQueue?: Promise<unknown>;
  };
};
type DrawingLiveMessage = {
  streamId?: unknown;
  protocol?: unknown;
  strokeIndex?: unknown;
  sequence?: unknown;
  offset?: unknown;
  pointCount?: unknown;
  stroke?: unknown;
  points?: unknown;
};

type DrawingOperation = 'start' | 'append' | 'end' | 'reset' | 'remove' | 'sync';
const MAX_LIVE_STROKE_POINTS = 100_000;
const MAX_REPAIRS_PER_SECOND = 12;

function pointCount(value: unknown, minimum: number): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= minimum &&
    value <= MAX_LIVE_STROKE_POINTS
  );
}

function validPoints(value: unknown): value is Array<{ x: number; y: number }> {
  return (
    Array.isArray(value) &&
    value.every(
      (point) =>
        point &&
        typeof point === 'object' &&
        typeof point.x === 'number' &&
        Number.isFinite(point.x) &&
        point.x >= 0 &&
        point.x <= 1 &&
        typeof point.y === 'number' &&
        Number.isFinite(point.y) &&
        point.y >= 0 &&
        point.y <= 1,
    )
  );
}

@Injectable()
@WebSocketGateway(socketOptions)
export class MessagesGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer() private server!: Server;
  private readonly onlineSocketsByUser = new Map<string, Set<string>>();
  private readonly arenaLastActions = new Map<
    string,
    {
      actionId: string;
      senderUserId: string;
      targetUserId?: string;
      action: ArenaActionType;
      resolved: boolean;
      timestamp: string;
    }
  >();

  constructor(
    private readonly jwtService: JwtService,
    @Inject(forwardRef(() => CouplesService))
    private readonly couplesService: CouplesService,
    @Optional()
    @Inject(forwardRef(() => UsersService))
    private readonly usersService?: UsersService,
  ) {}

  afterInit(server: Server): void {
    server.use((client, next) => {
      const token = client.handshake.auth?.token;
      if (typeof token !== 'string') {
        next(new Error('Unauthorized'));
        return;
      }
      void this.jwtService
        .verifyAsync<AuthTokenPayload>(token)
        .then(async (payload) => {
          if (payload.kind !== 'access' || !payload.sub) {
            next(new Error('Unauthorized'));
            return;
          }
          (client as AuthenticatedSocket).data.userId = payload.sub;
          await client.join(userRoom(payload.sub));
          if (payload.exp) {
            const expiresIn = Math.max(0, payload.exp * 1000 - Date.now());
            const expiryTimer = setTimeout(() => client.disconnect(true), expiresIn);
            client.once('disconnect', () => clearTimeout(expiryTimer));
          }
          next();
        })
        .catch(() => next(new Error('Unauthorized')));
    });
  }

  private registerSocketPresence(client: AuthenticatedSocket, userId: string): boolean {
    const socketId = client.id || client.data.presenceSocketId || randomUUID();
    client.data.presenceSocketId = socketId;
    let userSockets = this.onlineSocketsByUser.get(userId);
    const wasOffline = !userSockets || userSockets.size === 0;
    if (!userSockets) {
      userSockets = new Set<string>();
      this.onlineSocketsByUser.set(userId, userSockets);
    }
    userSockets.add(socketId);
    return wasOffline;
  }

  private unregisterSocketPresence(client: AuthenticatedSocket, userId: string): boolean {
    const socketId = client.data.presenceSocketId || client.id;
    const userSockets = this.onlineSocketsByUser.get(userId);
    if (!userSockets || !socketId) return false;
    userSockets.delete(socketId);
    if (userSockets.size === 0) {
      this.onlineSocketsByUser.delete(userId);
      return true;
    }
    return false;
  }

  isUserOnline(userId: string): boolean {
    return (this.onlineSocketsByUser.get(userId)?.size ?? 0) > 0;
  }

  async handleConnection(client: AuthenticatedSocket): Promise<void> {
    const userId = client.data.userId;
    if (!userId) return;
    const transitionedOnline = this.registerSocketPresence(client, userId);
    if (!transitionedOnline || !this.server) return;
    try {
      const couple = await this.couplesService.getMyCouple({ id: userId, email: '' });
      if (couple?.status === 'connected') {
        this.server.to(this.room(couple.id)).emit('partner:presence', {
          userId,
          online: true,
          timestamp: new Date().toISOString(),
        });
      }
    } catch {
      // Transient lookup errors during socket connect should not drop the connection.
    }
  }

  @SubscribeMessage('couple:join')
  async joinCouple(@ConnectedSocket() client: AuthenticatedSocket) {
    const userId = client.data.userId;
    if (!userId) {
      client.disconnect(true);
      return { ok: false };
    }
    this.registerSocketPresence(client, userId);
    const couple = await this.couplesService.getMyCouple({ id: userId, email: '' });
    if (!couple || couple.status !== 'connected' || couple.memberCount !== 2) return { ok: false };
    if (!(await this.enterRooms(client, userId, couple.id, [this.room(couple.id)]))) {
      return { ok: false };
    }
    client.to?.(this.room(couple.id))?.emit?.('partner:presence', {
      userId,
      online: true,
      timestamp: new Date().toISOString(),
    });
    if (couple.partner?.id) {
      client.emit?.('partner:presence', {
        userId: couple.partner.id,
        online: this.isUserOnline(couple.partner.id),
        timestamp: new Date().toISOString(),
      });
    }
    return { ok: true, coupleId: couple.id };
  }

  @SubscribeMessage('drawing:join')
  joinDrawing(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() message: DrawingLiveMessage,
  ) {
    return this.inDrawingOrder(client, () => this.performJoinDrawing(client, message));
  }

  private async performJoinDrawing(client: AuthenticatedSocket, message: DrawingLiveMessage) {
    const userId = client.data.userId;
    if (!userId) return { ok: false };
    const streamId = typeof message?.streamId === 'string' ? message.streamId : '';
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(streamId)) return { ok: false };
    const protocol = message.protocol === undefined ? 1 : message.protocol;
    if (protocol !== 1 && protocol !== 2) return { ok: false };
    const couple = await this.couplesService.getMyCouple({ id: userId, email: '' });
    if (!couple || couple.status !== 'connected' || couple.memberCount !== 2) {
      return { ok: false };
    }
    const room = this.drawingRoom(couple.id);
    const previousStreamId = client.data.activeDrawingStreamId;
    const previousCoupleId = client.data.activeDrawingCoupleId;
    if (!(await this.enterRooms(client, userId, couple.id, [room, this.room(couple.id)]))) {
      return { ok: false };
    }
    if (!client.rooms.has(room)) return { ok: false };
    if (previousStreamId && previousStreamId !== streamId && previousCoupleId === couple.id) {
      client.to(room).emit('drawing:partner:left', { userId, streamId: previousStreamId });
    }
    client.data.activeDrawingStreamId = streamId;
    client.data.activeDrawingCoupleId = couple.id;
    client.data.drawingProtocol = protocol;
    client.to(room).emit('drawing:sync-request', {
      requesterUserId: userId,
      ...(protocol === 2 ? { requesterStreamId: streamId } : {}),
    });
    const presence = await this.emitDrawingPresence(couple.id, client);
    if (!client.rooms.has(room) || client.data.activeDrawingStreamId !== streamId)
      return { ok: false };
    return {
      ok: true,
      partnerOnline: presence.activeUserIds.some((id) => id !== userId),
      ...presence,
    };
  }

  @SubscribeMessage('drawing:leave')
  leaveDrawing(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() message?: DrawingLiveMessage,
  ) {
    return this.inDrawingOrder(client, () => this.performLeaveDrawing(client, message));
  }

  private async performLeaveDrawing(client: AuthenticatedSocket, message?: DrawingLiveMessage) {
    const userId = client.data.userId;
    if (!userId) return { ok: false };
    // One phone shares a socket between screens: a late goodbye from a closed drawing must not
    // end the one opened after it. Older apps send no stream and always mean the current one.
    if (
      typeof message?.streamId === 'string' &&
      client.data.activeDrawingStreamId &&
      message.streamId !== client.data.activeDrawingStreamId
    ) {
      return { ok: true };
    }
    // A stale leave after pairing again must never address the new partner.
    const coupleId = client.data.activeDrawingCoupleId;
    const streamId = client.data.activeDrawingStreamId;
    client.data.activeDrawingStreamId = undefined;
    client.data.activeDrawingCoupleId = undefined;
    client.data.drawingProtocol = undefined;
    if (coupleId) {
      const room = this.drawingRoom(coupleId);
      if (!client.rooms.has(room)) return { ok: true };
      if (streamId) client.to(room).emit('drawing:partner:left', { userId, streamId });
      await client.leave(room);
      await this.emitDrawingPresence(coupleId);
    }
    return { ok: true };
  }

  handleDisconnect(client: AuthenticatedSocket): void {
    const userId = client.data.userId;
    const streamId = client.data.activeDrawingStreamId;
    const coupleId = client.data.activeDrawingCoupleId;
    const arenaCoupleId = client.data.activeArenaCoupleId;
    client.data.activeDrawingStreamId = undefined;
    client.data.activeDrawingCoupleId = undefined;
    client.data.drawingProtocol = undefined;
    client.data.activeArenaCoupleId = undefined;
    if (userId) {
      const transitionedOffline = this.unregisterSocketPresence(client, userId);
      if (transitionedOffline && this.server) {
        void this.couplesService
          .getMyCouple({ id: userId, email: '' })
          .then((couple) => {
            if (couple?.status === 'connected') {
              this.server.to(this.room(couple.id)).emit('partner:presence', {
                userId,
                online: false,
                timestamp: new Date().toISOString(),
              });
            }
          })
          .catch(() => undefined);
      }
    }
    if (userId && coupleId && this.server) {
      if (streamId) {
        this.server
          .to(this.drawingRoom(coupleId))
          .emit('drawing:partner:left', { userId, streamId });
      }
      void this.emitDrawingPresence(coupleId);
    }
    if (userId && arenaCoupleId && this.server) {
      void this.emitArenaState(arenaCoupleId);
    }
  }

  @SubscribeMessage('join_arena')
  async joinArena(@ConnectedSocket() client: AuthenticatedSocket) {
    const userId = client.data.userId;
    if (!userId) return { ok: false };
    const couple = await this.couplesService.getMyCouple({ id: userId, email: '' });
    if (!couple || couple.status !== 'connected' || couple.memberCount !== 2) {
      return { ok: false };
    }
    const arenaRoom = this.arenaRoom(couple.id);
    if (!(await this.enterRooms(client, userId, couple.id, [arenaRoom, this.room(couple.id)]))) {
      return { ok: false };
    }
    client.data.activeArenaCoupleId = couple.id;
    const state = await this.emitArenaState(couple.id, userId, client);
    return { ok: true, ...state };
  }

  @SubscribeMessage('leave_arena')
  async leaveArena(@ConnectedSocket() client: AuthenticatedSocket) {
    const userId = client.data.userId;
    if (!userId) return { ok: false };
    const couple = await this.couplesService.getMyCouple({ id: userId, email: '' });
    const coupleId = couple?.id ?? client.data.activeArenaCoupleId;
    client.data.activeArenaCoupleId = undefined;
    if (coupleId) {
      await client.leave(this.arenaRoom(coupleId));
      await this.emitArenaState(coupleId);
    }
    return { ok: true };
  }

  @SubscribeMessage('arena_action')
  async handleArenaAction(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() message: ArenaActionMessage,
  ) {
    const userId = client.data.userId;
    if (!userId) return { ok: false };
    const action = typeof message?.action === 'string' ? message.action : '';
    if (!VALID_ARENA_ACTIONS.has(action as ArenaActionType)) return { ok: false };
    const typedAction = action as ArenaActionType;
    const couple = await this.couplesService.getMyCouple({ id: userId, email: '' });
    if (!couple || couple.status !== 'connected' || couple.memberCount !== 2) {
      return { ok: false };
    }
    const arenaRoom = this.arenaRoom(couple.id);
    if (!client.rooms.has(arenaRoom) && client.data.activeArenaCoupleId !== couple.id) {
      return { ok: false };
    }

    const clientActionId =
      typeof message?.clientActionId === 'string' &&
      /^[a-zA-Z0-9_-]{1,64}$/.test(message.clientActionId)
        ? message.clientActionId
        : undefined;
    const resolved = typedAction === 'offer_coffee' || typedAction === 'accept_makeup';
    const event = {
      actionId: clientActionId ?? randomUUID(),
      coupleId: couple.id,
      senderUserId: userId,
      ...(couple.partner?.id ? { targetUserId: couple.partner.id } : {}),
      action: typedAction,
      resolved,
      timestamp: new Date().toISOString(),
    };

    if (resolved) {
      this.arenaLastActions.delete(couple.id);
      const resetUserIds = [userId, ...(couple.partner?.id ? [couple.partner.id] : [])];
      if (this.usersService) {
        await Promise.all(
          resetUserIds.map(async (memberId) => {
            try {
              const member = await this.usersService?.findById(memberId);
              if (member?.mood === 'angry') {
                await this.usersService?.updateById(memberId, {
                  mood: 'calm',
                  shareMood: member.shareMood,
                });
                if (member.shareMood) {
                  this.broadcastMoodUpdate(couple.id, {
                    userId: memberId,
                    mood: 'calm',
                    shareMood: true,
                    displayName: member.displayName,
                    updatedAt: new Date().toISOString(),
                  });
                }
              }
            } catch {
              // Keep resolution atomic in socket layer even if profile lookup misses.
            }
          }),
        );
      }
      this.server?.to(arenaRoom).emit('arena_action', event);
      this.server?.to(this.room(couple.id)).emit('arena_action', event);
      this.server?.to(arenaRoom).emit('arena_resolved', event);
      this.server?.to(this.room(couple.id)).emit('arena_resolved', event);
      return { ok: true, event };
    }

    this.arenaLastActions.set(couple.id, event);
    this.server?.to(arenaRoom).emit('arena_action', event);
    return { ok: true, event };
  }

  @SubscribeMessage('drawing:stroke:start')
  async startLiveStroke(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() message: DrawingLiveMessage,
  ) {
    return this.broadcastLiveDrawing(client, 'drawing:live:start', message, 'start');
  }

  @SubscribeMessage('drawing:stroke:append')
  async appendLiveStroke(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() message: DrawingLiveMessage,
  ) {
    return this.broadcastLiveDrawing(client, 'drawing:live:append', message, 'append');
  }

  @SubscribeMessage('drawing:stroke:end')
  async endLiveStroke(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() message: DrawingLiveMessage,
  ) {
    return this.broadcastLiveDrawing(client, 'drawing:live:end', message, 'end');
  }

  @SubscribeMessage('drawing:reset')
  async resetLiveDrawing(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() message: DrawingLiveMessage,
  ) {
    return this.broadcastLiveDrawing(client, 'drawing:live:reset', message, 'reset');
  }

  @SubscribeMessage('drawing:stroke:remove')
  removeLiveStroke(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() message: DrawingLiveMessage,
  ) {
    return this.broadcastLiveDrawing(client, 'drawing:live:remove', message, 'remove');
  }

  @SubscribeMessage('drawing:sync')
  requestDrawingSync(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() message: DrawingLiveMessage,
  ) {
    return this.broadcastLiveDrawing(client, 'drawing:sync-request', message, 'sync');
  }

  /** Ends everything live between two people. Each phone is told on its own sockets. */
  closeCouple(coupleId: string, memberIds: string[]): void {
    this.arenaLastActions.delete(coupleId);
    if (!this.server) return;
    for (const userId of memberIds) {
      this.server.to(userRoom(userId)).emit('couple:unpaired', { coupleId });
    }
    const rooms = [this.room(coupleId), this.drawingRoom(coupleId), this.arenaRoom(coupleId)];
    this.server.in(rooms).socketsLeave(rooms);
  }

  /**
   * A join that looked the couple up just before an unpair would otherwise slip in after the
   * rooms were emptied. Unpairing changes the record first, so looking again settles it.
   */
  private async enterRooms(
    client: AuthenticatedSocket,
    userId: string,
    coupleId: string,
    rooms: string[],
  ): Promise<boolean> {
    for (const room of rooms) await client.join(room);
    const current = await this.couplesService.getMyCouple({ id: userId, email: '' });
    if (current?.id === coupleId && current.status === 'connected') return true;
    for (const room of rooms) await client.leave(room);
    return false;
  }

  broadcastCreated(coupleId: string, message: StoredMessage): void {
    this.server?.to(this.room(coupleId)).emit('message:created', message);
  }

  broadcastReaction(coupleId: string, message: StoredMessage): void {
    this.server?.to(this.room(coupleId)).emit('message:updated', message);
  }

  broadcastDrawing(coupleId: string, drawing: unknown): void {
    this.server?.to(this.room(coupleId)).emit('drawing:created', drawing);
  }

  broadcastDrawingDeleted(coupleId: string, drawingId: string): void {
    this.server?.to(this.room(coupleId)).emit('drawing:deleted', { id: drawingId });
  }

  private async emitDrawingPresence(coupleId: string, joiningClient?: AuthenticatedSocket) {
    const activeUsers = new Set<string>();
    if (this.server) {
      const sockets = await this.server.in(this.drawingRoom(coupleId)).fetchSockets();
      // Check every phone, including a second device belonging to the same partner.
      // If a join isn't visible to the adapter yet, keep the legacy replay path.
      let canPatch = sockets.length > 0;
      let sawJoining = !joiningClient;
      for (const sock of sockets) {
        if (
          typeof sock.data.userId === 'string' &&
          typeof sock.data.activeDrawingStreamId === 'string' &&
          sock.data.activeDrawingCoupleId === coupleId
        ) {
          activeUsers.add(sock.data.userId);
          if (sock.data.drawingProtocol !== 2) canPatch = false;
          if (sock.id === joiningClient?.id) sawJoining = true;
        } else canPatch = false;
      }
      if (joiningClient?.data.userId && joiningClient.data.activeDrawingStreamId) {
        activeUsers.add(joiningClient.data.userId);
      }
      const presence = {
        activeUserIds: [...activeUsers],
        ...(canPatch && sawJoining ? { canPatch: true } : {}),
      };
      // Drawing participants always join the couple room as well as the drawing room.
      this.server.to(this.room(coupleId)).emit('drawing:presence', { coupleId, ...presence });
      return presence;
    }
    return { activeUserIds: joiningClient?.data.userId ? [joiningClient.data.userId] : [] };
  }

  broadcastNotification(userId: string, payload: unknown): void {
    this.server?.to(userRoom(userId)).emit('notification:created', payload);
  }

  broadcastNotificationRead(userId: string, payload: unknown): void {
    this.server?.to(userRoom(userId)).emit('notification:read', payload);
  }

  broadcastMoodUpdate(
    coupleId: string,
    payload: {
      userId: string;
      mood?: string;
      shareMood: boolean;
      displayName: string;
      message?: string;
      updatedAt: string;
    },
  ): void {
    this.server?.to(this.room(coupleId)).emit('mood:updated', payload);
    this.server?.to(this.arenaRoom(coupleId)).emit('mood:updated', payload);
  }

  broadcastCoupleInteraction(
    coupleId: string,
    payload: {
      interactionId: string;
      senderUserId: string;
      senderName: string;
      kind: 'flower' | 'hug' | 'makeup';
      message?: string;
      createdAt: string;
    },
  ): void {
    this.server?.to(this.room(coupleId)).emit('couple:interaction', payload);
  }

  private async emitArenaState(
    coupleId: string,
    joiningUserId?: string,
    joiningClient?: AuthenticatedSocket,
  ) {
    const activeUsers = new Set<string>();
    if (this.server) {
      const sockets = await this.server.in(this.arenaRoom(coupleId)).fetchSockets();
      for (const sock of sockets) {
        if (typeof sock.data.userId === 'string' && sock.data.activeArenaCoupleId === coupleId) {
          activeUsers.add(sock.data.userId);
        }
      }
      if (joiningUserId && joiningClient?.data.activeArenaCoupleId === coupleId) {
        activeUsers.add(joiningUserId);
      }
    } else if (joiningUserId) {
      activeUsers.add(joiningUserId);
    }

    const activeUserIds = [...activeUsers];
    const moodByUserId: Record<string, string> = {};
    if (this.usersService) {
      await Promise.all(
        activeUserIds.map(async (uid) => {
          try {
            const member = await this.usersService?.findById(uid);
            if (member?.shareMood && member.mood) {
              moodByUserId[uid] = member.mood;
            }
          } catch {
            // Ignore missing lookup in transient state.
          }
        }),
      );
    }
    const payload = {
      coupleId,
      activeUserIds,
      moodByUserId,
      lastAction: this.arenaLastActions.get(coupleId) ?? null,
    };
    this.server?.to(this.arenaRoom(coupleId)).emit('arena_state', payload);
    return payload;
  }

  async isUserDrawing(userId: string, coupleId: string): Promise<boolean> {
    if (!this.server) return false;
    const sockets = await this.server.in(userRoom(userId)).fetchSockets();
    return sockets.some(
      (socket) =>
        socket.data.activeDrawingCoupleId === coupleId &&
        typeof socket.data.activeDrawingStreamId === 'string',
    );
  }

  private broadcastLiveDrawing(
    client: AuthenticatedSocket,
    event: string,
    message: DrawingLiveMessage,
    kind: DrawingOperation,
  ): Promise<{ ok: boolean }> {
    return this.inDrawingOrder(client, () =>
      this.performLiveDrawingBroadcast(client, event, message, kind),
    );
  }

  /** Keep strokes behind any pending async join and ahead of a subsequent leave. */
  private inDrawingOrder<T>(client: AuthenticatedSocket, step: () => T | Promise<T>): Promise<T> {
    const previous = client.data.drawingQueue ?? Promise.resolve();
    const task = previous.catch(() => undefined).then(step);
    client.data.drawingQueue = task;
    return task;
  }

  private performLiveDrawingBroadcast(
    client: AuthenticatedSocket,
    event: string,
    message: DrawingLiveMessage,
    kind: DrawingOperation,
  ) {
    const userId = client.data.userId;
    const coupleId = client.data.activeDrawingCoupleId;
    const streamId = client.data.activeDrawingStreamId;
    if (!userId || !coupleId || !streamId || message?.streamId !== streamId) return { ok: false };
    // enterRooms rechecks membership before binding this socket. closeCouple evicts
    // both phones on unpair. Check the room at dequeue time, without a DB read per point batch.
    const room = this.drawingRoom(coupleId);
    if (!client.rooms.has(room)) return { ok: false };
    if ((kind === 'remove' || kind === 'sync') && client.data.drawingProtocol !== 2)
      return { ok: false };
    const strokeIndex = message.strokeIndex;
    if (
      kind !== 'reset' &&
      (!Number.isInteger(strokeIndex) || Number(strokeIndex) < 0 || Number(strokeIndex) > 500)
    ) {
      return { ok: false };
    }

    let clean: Record<string, unknown> = { streamId, userId };
    if (kind === 'start') {
      const stroke = message.stroke;
      if (!stroke || typeof stroke !== 'object') return { ok: false };
      const value = stroke as Record<string, unknown>;
      if (
        typeof value.color !== 'string' ||
        !/^#[0-9a-fA-F]{6,8}$/.test(value.color) ||
        typeof value.width !== 'number' ||
        !Number.isFinite(value.width) ||
        value.width < 1 ||
        value.width > 32 ||
        !validPoints(value.points) ||
        value.points.length < 1 ||
        value.points.length > 300
      )
        return { ok: false };
      clean = {
        ...clean,
        strokeIndex,
        stroke: {
          color: value.color,
          width: value.width,
          points: value.points,
          ...(value.eraser === true ? { eraser: true } : {}),
          ...(typeof value.id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value.id)
            ? { id: value.id }
            : {}),
        },
      };
    } else if (kind === 'append') {
      if (
        !Number.isSafeInteger(message.sequence) ||
        Number(message.sequence) < 0 ||
        !validPoints(message.points) ||
        message.points.length < 1 ||
        message.points.length > 40
      ) {
        return { ok: false };
      }
      clean = { ...clean, strokeIndex, sequence: message.sequence, points: message.points };
      if (message.offset !== undefined) {
        if (
          !pointCount(message.offset, 0) ||
          message.offset + message.points.length > MAX_LIVE_STROKE_POINTS
        )
          return { ok: false };
        clean.offset = message.offset;
      }
    } else if (kind === 'end') {
      clean = { ...clean, strokeIndex };
      if (message.pointCount !== undefined) {
        if (!pointCount(message.pointCount, 1)) return { ok: false };
        clean.pointCount = message.pointCount;
      }
    } else if (kind === 'remove') {
      clean = { ...clean, strokeIndex };
    } else if (kind === 'sync') {
      // A request can elicit a whole stroke. Bound replays even if the peer keeps
      // reporting gaps, and never allow the client to choose a different room.
      const now = Date.now();
      let window = client.data.drawingRepairWindow;
      if (!window || now >= window.until) {
        window = { until: now + 1000, count: 0 };
        client.data.drawingRepairWindow = window;
      }
      if (window.count >= MAX_REPAIRS_PER_SECOND) return { ok: false };
      window.count++;
      clean = { requesterUserId: userId, requesterStreamId: streamId, strokeIndex };
    }
    client.to(room).emit(event, clean);
    return { ok: true };
  }

  private room(coupleId: string): string {
    return `couple:${coupleId}`;
  }

  private drawingRoom(coupleId: string): string {
    return `couple:${coupleId}:drawing`;
  }

  private arenaRoom(coupleId: string): string {
    return `couple:${coupleId}:arena`;
  }
}
