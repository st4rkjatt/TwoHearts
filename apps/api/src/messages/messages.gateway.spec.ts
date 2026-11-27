import type { JwtService } from '@nestjs/jwt';
import type { Server, Socket } from 'socket.io';

import { InMemoryCouplesRepository } from '../couples/couples.repository';
import { CouplesService } from '../couples/couples.service';
import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { MessagesGateway } from './messages.gateway';

type HandshakeMiddleware = (client: Socket, next: (error?: Error) => void) => void;

describe('MessagesGateway', () => {
  it('authenticates the handshake and joins only the signed-in user couple room', async () => {
    const users = new UsersService(new InMemoryUsersRepository());
    const couples = new CouplesService(users, new InMemoryCouplesRepository());
    const first = await users.create({
      email: 'first@example.test',
      passwordHash: 'test-hash',
      displayName: 'First',
      city: 'City',
    });
    const second = await users.create({
      email: 'second@example.test',
      passwordHash: 'test-hash',
      displayName: 'Second',
      city: 'City',
    });
    const code = await couples.generatePairingCode({ id: first.id, email: first.email });
    const connected = await couples.connect(
      { id: second.id, email: second.email },
      code.pairingCode,
    );
    const jwtService = {
      verifyAsync: jest.fn().mockResolvedValue({ sub: second.id, kind: 'access' }),
    } as unknown as JwtService;
    const gateway = new MessagesGateway(jwtService, couples);
    let middleware!: HandshakeMiddleware;
    gateway.afterInit({
      use: (handler: HandshakeMiddleware) => {
        middleware = handler;
      },
    } as unknown as Server);
    const socket = {
      handshake: { auth: { token: 'valid-test-token' } },
      data: {},
      join: jest.fn(),
      disconnect: jest.fn(),
    } as unknown as Socket & { data: { userId?: string } };
    await new Promise<void>((resolve, reject) =>
      middleware(socket, (error) => (error ? reject(error) : resolve())),
    );
    await expect(gateway.joinCouple(socket)).resolves.toEqual({
      ok: true,
      coupleId: connected.id,
    });
    expect(socket.data.userId).toBe(second.id);
    expect(socket.join).toHaveBeenCalledWith(`couple:${connected.id}`);
  });

  it('rejects handshakes without a valid access token', async () => {
    const couples = new CouplesService(
      new UsersService(new InMemoryUsersRepository()),
      new InMemoryCouplesRepository(),
    );
    const gateway = new MessagesGateway(
      { verifyAsync: jest.fn().mockRejectedValue(new Error('expired')) } as unknown as JwtService,
      couples,
    );
    let middleware!: HandshakeMiddleware;
    gateway.afterInit({
      use: (handler: HandshakeMiddleware) => {
        middleware = handler;
      },
    } as unknown as Server);
    const socket = {
      handshake: { auth: {} },
      data: {},
      disconnect: jest.fn(),
    } as unknown as Socket;
    await expect(
      new Promise<void>((resolve, reject) =>
        middleware(socket, (error) => (error ? reject(error) : resolve())),
      ),
    ).rejects.toThrow('Unauthorized');
  });

  it('reports only an authenticated socket with an active drawing stream as drawing', async () => {
    const gateway = new MessagesGateway({} as JwtService, {} as CouplesService);
    const fetchSockets = jest.fn().mockResolvedValue([
      {
        data: {
          activeDrawingCoupleId: 'couple-one',
          activeDrawingStreamId: 'stream-one',
        },
      },
      { data: {} },
    ]);
    Object.defineProperty(gateway, 'server', {
      value: { in: jest.fn().mockReturnValue({ fetchSockets }) },
    });

    await expect(gateway.isUserDrawing('recipient', 'couple-one')).resolves.toBe(true);
    await expect(gateway.isUserDrawing('recipient', 'couple-two')).resolves.toBe(false);
    expect(fetchSockets).toHaveBeenCalledTimes(2);
  });

  it('streams validated stroke batches in both directions only from joined couple drawing screens', async () => {
    const users = new UsersService(new InMemoryUsersRepository());
    const couples = new CouplesService(users, new InMemoryCouplesRepository());
    const first = await users.create({
      email: 'artist-a@example.test',
      passwordHash: 'test-hash',
      displayName: 'Artist A',
      city: 'City',
    });
    const second = await users.create({
      email: 'artist-b@example.test',
      passwordHash: 'test-hash',
      displayName: 'Artist B',
      city: 'City',
    });
    const outsider = await users.create({
      email: 'outsider@example.test',
      passwordHash: 'test-hash',
      displayName: 'Outsider',
      city: 'City',
    });
    const code = await couples.generatePairingCode({ id: first.id, email: first.email });
    const couple = await couples.connect({ id: second.id, email: second.email }, code.pairingCode);
    const gateway = new MessagesGateway({} as JwtService, couples);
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
      } as unknown as Socket & { data: { userId?: string } };
      return { socket, rooms, emit };
    };
    const a = makeSocket(first.id);
    const b = makeSocket(second.id);
    const sockets = [a.socket, b.socket];
    const serverEmit = jest.fn();
    (gateway as unknown as { server: unknown }).server = {
      in: jest.fn((room: string) => ({
        fetchSockets: jest.fn(async () => sockets.filter((sock) => sock.rooms.has(room))),
      })),
      to: jest.fn(() => ({ emit: serverEmit })),
    };
    await expect(gateway.joinDrawing(a.socket, { streamId: 'rahul-session' })).resolves.toEqual({
      ok: true,
      partnerOnline: false,
      activeUserIds: [first.id],
    });
    await expect(gateway.joinDrawing(b.socket, { streamId: 'priya-session' })).resolves.toEqual({
      ok: true,
      partnerOnline: true,
      activeUserIds: [first.id, second.id],
    });

    await expect(
      gateway.startLiveStroke(a.socket, {
        streamId: 'rahul-session',
        strokeIndex: 0,
        stroke: { color: '#B94F73', width: 5, points: [{ x: 0.1, y: 0.2 }] },
      }),
    ).resolves.toEqual({ ok: true });
    expect(a.emit).toHaveBeenCalledWith('drawing:live:start', {
      streamId: 'rahul-session',
      userId: first.id,
      strokeIndex: 0,
      stroke: { color: '#B94F73', width: 5, points: [{ x: 0.1, y: 0.2 }] },
    });

    await expect(
      gateway.appendLiveStroke(b.socket, {
        streamId: 'priya-session',
        strokeIndex: 0,
        sequence: 1,
        points: [{ x: 0.7, y: 0.8 }],
      }),
    ).resolves.toEqual({ ok: true });
    expect(b.emit).toHaveBeenCalledWith('drawing:live:append', {
      streamId: 'priya-session',
      userId: second.id,
      strokeIndex: 0,
      sequence: 1,
      points: [{ x: 0.7, y: 0.8 }],
    });

    const unpaired = makeSocket(outsider.id);
    await expect(
      gateway.joinDrawing(unpaired.socket, { streamId: 'outsider-session' }),
    ).resolves.toEqual({ ok: false });
    await expect(
      gateway.startLiveStroke(unpaired.socket, {
        streamId: 'outsider-session',
        strokeIndex: 0,
        stroke: { color: '#B94F73', width: 5, points: [{ x: 0.1, y: 0.2 }] },
      }),
    ).resolves.toEqual({ ok: false });
    expect(couple.status).toBe('connected');
  });

  it('preserves FIFO emit order when rapid drawing events resolve out of order', async () => {
    const delays = [30, 1, 15];
    const couples = {
      getMyCouple: jest.fn().mockImplementation(
        () =>
          new Promise((resolve) => {
            const delay = delays.shift() ?? 0;
            setTimeout(
              () => resolve({ id: 'couple-1', status: 'connected', memberCount: 2 }),
              delay,
            );
          }),
      ),
    } as unknown as CouplesService;
    const gateway = new MessagesGateway({} as JwtService, couples);
    const emitted: string[] = [];
    const socket = {
      id: 'socket-a',
      data: { userId: 'user-a' },
      rooms: new Set(['socket-a', 'couple:couple-1:drawing']),
      join: jest.fn(),
      to: jest.fn(() => ({
        emit: jest.fn((event: string) => {
          emitted.push(event);
        }),
      })),
    } as unknown as Socket & {
      data: { userId?: string; activeDrawingStreamId?: string };
    };
    socket.data.activeDrawingStreamId = 'stream-1';

    await Promise.all([
      gateway.resetLiveDrawing(socket, { streamId: 'stream-1' }),
      gateway.startLiveStroke(socket, {
        streamId: 'stream-1',
        strokeIndex: 0,
        stroke: { color: '#B94F73', width: 5, points: [{ x: 0.2, y: 0.3 }] },
      }),
      gateway.appendLiveStroke(socket, {
        streamId: 'stream-1',
        strokeIndex: 0,
        sequence: 1,
        points: [{ x: 0.4, y: 0.5 }],
      }),
    ]);

    expect(emitted).toEqual(['drawing:live:reset', 'drawing:live:start', 'drawing:live:append']);
  });
});
