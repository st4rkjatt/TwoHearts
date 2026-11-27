import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';

import { CouplesService } from '../couples/couples.service';
import { AuthTokenPayload } from '../auth/auth.types';
import { StoredMessage } from './messages.repository';

type AuthenticatedSocket = Socket & {
  data: {
    userId?: string;
    activeDrawingStreamId?: string;
    activeDrawingCoupleId?: string;
    drawingQueue?: Promise<unknown>;
  };
};
type DrawingLiveMessage = {
  streamId?: unknown;
  strokeIndex?: unknown;
  sequence?: unknown;
  stroke?: unknown;
  points?: unknown;
};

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
@WebSocketGateway({
  cors: {
    origin: (origin, callback) => {
      const configured = (process.env.ALLOWED_ORIGINS ?? '*')
        .split(',')
        .map((value) => value.trim());
      if (!origin || configured.includes('*') || configured.includes(origin)) callback(null, true);
      else callback(new Error('Origin is not allowed'), false);
    },
  },
})
export class MessagesGateway {
  @WebSocketServer() private server!: Server;
  constructor(
    private readonly jwtService: JwtService,
    private readonly couplesService: CouplesService,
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
          await client.join(this.userRoom(payload.sub));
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

  @SubscribeMessage('couple:join')
  async joinCouple(@ConnectedSocket() client: AuthenticatedSocket) {
    const userId = client.data.userId;
    if (!userId) {
      client.disconnect(true);
      return { ok: false };
    }
    const couple = await this.couplesService.getMyCouple({ id: userId, email: '' });
    if (!couple || couple.status !== 'connected' || couple.memberCount !== 2) return { ok: false };
    await client.join(this.room(couple.id));
    return { ok: true, coupleId: couple.id };
  }

  @SubscribeMessage('drawing:join')
  async joinDrawing(
    @ConnectedSocket() client: AuthenticatedSocket,
    @MessageBody() message: DrawingLiveMessage,
  ) {
    const userId = client.data.userId;
    if (!userId) return { ok: false };
    const streamId = typeof message?.streamId === 'string' ? message.streamId : '';
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(streamId)) return { ok: false };
    const couple = await this.couplesService.getMyCouple({ id: userId, email: '' });
    if (!couple || couple.status !== 'connected' || couple.memberCount !== 2) {
      return { ok: false };
    }
    const room = this.drawingRoom(couple.id);
    const previousStreamId = client.data.activeDrawingStreamId;
    if (previousStreamId && previousStreamId !== streamId) {
      client.to(room).emit('drawing:partner:left', { userId, streamId: previousStreamId });
    }
    await client.join(room);
    await client.join(this.room(couple.id));
    client.data.activeDrawingStreamId = streamId;
    client.data.activeDrawingCoupleId = couple.id;
    client.to(room).emit('drawing:sync-request', { requesterUserId: userId });
    const activeUserIds = await this.emitDrawingPresence(couple.id, userId, client);
    return {
      ok: true,
      partnerOnline: activeUserIds.some((id) => id !== userId),
      activeUserIds,
    };
  }

  @SubscribeMessage('drawing:leave')
  async leaveDrawing(@ConnectedSocket() client: AuthenticatedSocket) {
    const userId = client.data.userId;
    if (!userId) return { ok: false };
    const couple = await this.couplesService.getMyCouple({ id: userId, email: '' });
    const fallbackCoupleId = client.data.activeDrawingCoupleId;
    const coupleId = couple?.id ?? fallbackCoupleId;
    const streamId = client.data.activeDrawingStreamId;
    client.data.activeDrawingStreamId = undefined;
    client.data.activeDrawingCoupleId = undefined;
    if (coupleId) {
      const room = this.drawingRoom(coupleId);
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
    client.data.activeDrawingStreamId = undefined;
    client.data.activeDrawingCoupleId = undefined;
    if (!userId || !coupleId || !this.server) return;
    if (streamId) {
      this.server.to(this.drawingRoom(coupleId)).emit('drawing:partner:left', { userId, streamId });
    }
    void this.emitDrawingPresence(coupleId);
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

  private async emitDrawingPresence(
    coupleId: string,
    joiningUserId?: string,
    joiningClient?: AuthenticatedSocket,
  ): Promise<string[]> {
    const activeUsers = new Set<string>();
    if (this.server) {
      const sockets = await this.server.in(this.drawingRoom(coupleId)).fetchSockets();
      for (const sock of sockets) {
        if (
          typeof sock.data.userId === 'string' &&
          typeof sock.data.activeDrawingStreamId === 'string' &&
          sock.data.activeDrawingCoupleId === coupleId
        ) {
          activeUsers.add(sock.data.userId);
        }
      }
      if (joiningUserId && joiningClient?.data.activeDrawingStreamId) {
        activeUsers.add(joiningUserId);
      }
      const activeUserIds = [...activeUsers];
      const payload = { coupleId, activeUserIds };
      this.server.to(this.room(coupleId)).emit('drawing:presence', payload);
      this.server.to(this.drawingRoom(coupleId)).emit('drawing:presence', payload);
      return activeUserIds;
    }
    if (joiningUserId) activeUsers.add(joiningUserId);
    return [...activeUsers];
  }

  broadcastNotification(userId: string, payload: unknown): void {
    this.server?.to(this.userRoom(userId)).emit('notification:created', payload);
  }

  broadcastNotificationRead(userId: string, payload: unknown): void {
    this.server?.to(this.userRoom(userId)).emit('notification:read', payload);
  }

  async isUserDrawing(userId: string, coupleId: string): Promise<boolean> {
    if (!this.server) return false;
    const sockets = await this.server.in(this.userRoom(userId)).fetchSockets();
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
    kind: 'start' | 'append' | 'end' | 'reset',
  ): Promise<{ ok: boolean }> {
    const previous = client.data.drawingQueue ?? Promise.resolve();
    const task = previous
      .catch(() => undefined)
      .then(() => this.performLiveDrawingBroadcast(client, event, message, kind));
    client.data.drawingQueue = task;
    return task;
  }

  private async performLiveDrawingBroadcast(
    client: AuthenticatedSocket,
    event: string,
    message: DrawingLiveMessage,
    kind: 'start' | 'append' | 'end' | 'reset',
  ) {
    const userId = client.data.userId;
    if (!userId) return { ok: false };
    const streamId = typeof message.streamId === 'string' ? message.streamId : '';
    const strokeIndex = message.strokeIndex;
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(streamId)) return { ok: false };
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
        !Number.isInteger(message.sequence) ||
        !validPoints(message.points) ||
        message.points.length < 1 ||
        message.points.length > 40
      ) {
        return { ok: false };
      }
      clean = { ...clean, strokeIndex, sequence: message.sequence, points: message.points };
    } else if (kind === 'end') {
      clean = { ...clean, strokeIndex };
    }
    const couple = await this.couplesService.getMyCouple({ id: userId, email: '' });
    if (!couple || couple.status !== 'connected' || couple.memberCount !== 2) return { ok: false };
    const room = this.drawingRoom(couple.id);
    if (!client.rooms.has(room) || client.data.activeDrawingStreamId !== streamId)
      return { ok: false };
    client.to(room).emit(event, clean);
    return { ok: true };
  }

  private room(coupleId: string): string {
    return `couple:${coupleId}`;
  }

  private drawingRoom(coupleId: string): string {
    return `couple:${coupleId}:drawing`;
  }

  private userRoom(userId: string): string {
    return `user:${userId}`;
  }
}
