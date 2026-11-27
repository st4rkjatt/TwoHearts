import { ForbiddenException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Server, Socket } from 'socket.io';

import { CouplesService } from '../couples/couples.service';
import { MessagesGateway } from '../messages/messages.gateway';
import { InMemoryAppNotificationsRepository } from '../notifications/app-notification.repository';
import { InMemoryNotificationDeviceRepository } from '../notifications/notification-device.repository';
import { NotificationsService } from '../notifications/notifications.service';
import { InMemoryDrawingsRepository } from './drawings.repository';
import { DrawingsService } from './drawings.service';

describe('Drawings live collaboration, presence & shared deletion', () => {
  const priya = { id: 'user-priya', email: 'priya@example.com' };
  const aman = { id: 'user-aman', email: 'aman@example.com' };
  const outsider = { id: 'user-outsider', email: 'other@example.com' };

  const makeMockCouplesService = () =>
    ({
      getMyCouple: jest.fn(async (user: { id: string }) => {
        if (user.id === priya.id) {
          return {
            id: 'couple-1',
            status: 'connected',
            memberCount: 2,
            partner: { id: aman.id, displayName: 'Aman', city: 'Mumbai' },
          };
        }
        if (user.id === aman.id) {
          return {
            id: 'couple-1',
            status: 'connected',
            memberCount: 2,
            partner: { id: priya.id, displayName: 'Priya', city: 'Delhi' },
          };
        }
        return {
          id: 'couple-2',
          status: 'connected',
          memberCount: 2,
          partner: { id: 'user-other-2', displayName: 'Other', city: 'Pune' },
        };
      }),
    }) as unknown as CouplesService;

  it('allows either partner in the couple to delete any shared drawing and rejects outsiders', async () => {
    const drawings = new DrawingsService(
      makeMockCouplesService(),
      new InMemoryDrawingsRepository(),
    );

    const created = await drawings.create(priya, {
      clientDrawingId: 'shared-1',
      title: 'Sketch · 10:15',
      backgroundColor: '#FFF8F4',
      strokes: [{ color: '#B94F73', width: 5, points: [{ x: 0.2, y: 0.3 }] }],
    });

    await expect(drawings.remove(outsider, created.drawing.id)).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    const removed = await drawings.remove(aman, created.drawing.id);
    expect(removed.id).toBe(created.drawing.id);
    await expect(drawings.list(priya)).resolves.toEqual([]);
  });

  it('cleans up inbox drawing notifications when a drawing is deleted', async () => {
    const notifications = new NotificationsService(
      new InMemoryNotificationDeviceRepository(),
      new InMemoryAppNotificationsRepository(),
    );

    await notifications.notifyDrawingSaved({
      recipientUserId: aman.id,
      actorUserId: priya.id,
      coupleId: 'couple-1',
      drawingId: 'drawing-42',
      title: 'Sketch · 21:05',
    });

    await expect(notifications.unreadCount(aman.id)).resolves.toBe(1);

    const updates = await notifications.deleteDrawingNotifications('drawing-42');
    expect(updates).toEqual([{ userId: aman.id, unreadCount: 0 }]);

    const inbox = await notifications.listInbox(aman.id);
    expect(inbox.notifications).toEqual([]);
    expect(inbox.unreadCount).toBe(0);
  });

  it('tracks live partner presence, preserves strokes on leave/disconnect, and forwards stroke id', async () => {
    const gateway = new MessagesGateway(
      new JwtService({ secret: 'test-secret' }),
      makeMockCouplesService(),
    );

    const makeSocket = (userId: string) => {
      const rooms = new Set<string>([`socket-${userId}`]);
      const emit = jest.fn();
      const socket = {
        id: `socket-${userId}`,
        data: { userId },
        rooms,
        join: jest.fn(async (room: string) => void rooms.add(room)),
        leave: jest.fn(async (room: string) => void rooms.delete(room)),
        to: jest.fn(() => ({ emit })),
      } as unknown as Socket & {
        data: { userId?: string; activeDrawingStreamId?: string; activeDrawingCoupleId?: string };
      };
      return { socket, emit };
    };

    const pSocket = makeSocket(priya.id);
    const aSocket = makeSocket(aman.id);
    const allSockets = [pSocket.socket, aSocket.socket];
    const serverEvents: Array<{ room: string; event: string; payload: unknown }> = [];

    (gateway as unknown as { server: Server }).server = {
      in: jest.fn((room: string) => ({
        fetchSockets: jest.fn(async () => allSockets.filter((sock) => sock.rooms.has(room))),
      })),
      to: jest.fn((room: string) => ({
        emit: jest.fn((event: string, payload: unknown) => {
          serverEvents.push({ room, event, payload });
        }),
      })),
    } as unknown as Server;

    const firstJoin = await gateway.joinDrawing(pSocket.socket, { streamId: 'priya-stream' });
    expect(firstJoin).toEqual({
      ok: true,
      partnerOnline: false,
      activeUserIds: [priya.id],
    });

    const secondJoin = await gateway.joinDrawing(aSocket.socket, { streamId: 'aman-stream' });
    expect(secondJoin).toEqual({
      ok: true,
      partnerOnline: true,
      activeUserIds: [priya.id, aman.id],
    });

    await expect(
      gateway.startLiveStroke(pSocket.socket, {
        streamId: 'priya-stream',
        strokeIndex: 0,
        stroke: {
          id: 'stroke-priya-1',
          color: '#B94F73',
          width: 5,
          points: [{ x: 0.1, y: 0.2 }],
        },
      }),
    ).resolves.toEqual({ ok: true });

    expect(pSocket.emit).toHaveBeenCalledWith('drawing:live:start', {
      streamId: 'priya-stream',
      userId: priya.id,
      strokeIndex: 0,
      stroke: {
        id: 'stroke-priya-1',
        color: '#B94F73',
        width: 5,
        points: [{ x: 0.1, y: 0.2 }],
      },
    });

    await gateway.leaveDrawing(aSocket.socket);
    expect(aSocket.emit).toHaveBeenCalledWith('drawing:partner:left', {
      userId: aman.id,
      streamId: 'aman-stream',
    });
    expect(aSocket.emit).not.toHaveBeenCalledWith('drawing:live:reset', expect.anything());
    expect(
      serverEvents.some(
        (entry) =>
          entry.event === 'drawing:presence' &&
          JSON.stringify(entry.payload) ===
            JSON.stringify({ coupleId: 'couple-1', activeUserIds: [priya.id] }),
      ),
    ).toBe(true);

    gateway.handleDisconnect(pSocket.socket);
    expect(
      serverEvents.some(
        (entry) =>
          entry.event === 'drawing:partner:left' &&
          JSON.stringify(entry.payload) ===
            JSON.stringify({ userId: priya.id, streamId: 'priya-stream' }),
      ),
    ).toBe(true);

    gateway.broadcastDrawingDeleted('couple-1', 'drawing-99');
    expect(serverEvents).toContainEqual({
      room: 'couple:couple-1',
      event: 'drawing:deleted',
      payload: { id: 'drawing-99' },
    });
  });
});
