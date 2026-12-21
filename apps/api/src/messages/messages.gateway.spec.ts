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

  it('preserves FIFO emit order when rapid drawing events follow a slow join', async () => {
    const delays = [30, 1];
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
    const rooms = new Set(['socket-a']);
    const socket = {
      id: 'socket-a',
      data: { userId: 'user-a' },
      rooms,
      join: jest.fn(async (room: string) => void rooms.add(room)),
      to: jest.fn(() => ({
        emit: jest.fn((event: string) => {
          emitted.push(event);
        }),
      })),
    } as unknown as Socket & {
      data: { userId?: string; activeDrawingStreamId?: string };
    };

    await Promise.all([
      gateway.joinDrawing(socket, { streamId: 'stream-1' }),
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

    expect(emitted).toEqual([
      'drawing:sync-request',
      'drawing:live:reset',
      'drawing:live:start',
      'drawing:live:append',
    ]);
    expect(couples.getMyCouple).toHaveBeenCalledTimes(2);
  });

  it('supports Grumpy Arena join_arena, pillow/paper-plane actions, and Make Up resolution', async () => {
    const users = new UsersService(new InMemoryUsersRepository());
    const couples = new CouplesService(users, new InMemoryCouplesRepository());
    const rahul = await users.create({
      email: 'rahul-arena@example.test',
      passwordHash: 'hash',
      displayName: 'Rahul',
      city: 'Delhi',
    });
    const priya = await users.create({
      email: 'priya-arena@example.test',
      passwordHash: 'hash',
      displayName: 'Priya',
      city: 'Mumbai',
    });
    const outsider = await users.create({
      email: 'outsider-arena@example.test',
      passwordHash: 'hash',
      displayName: 'Outsider',
      city: 'Pune',
    });
    await users.updateById(priya.id, { mood: 'angry', shareMood: true });
    const code = await couples.generatePairingCode({ id: rahul.id, email: rahul.email });
    const couple = await couples.connect({ id: priya.id, email: priya.email }, code.pairingCode);

    const gateway = new MessagesGateway({} as JwtService, couples, users);
    const makeSocket = (userId: string) => {
      const rooms = new Set<string>([`socket-${userId}`]);
      const socket = {
        id: `socket-${userId}`,
        data: { userId },
        rooms,
        join: jest.fn(async (room: string) => void rooms.add(room)),
        leave: jest.fn(async (room: string) => void rooms.delete(room)),
        to: jest.fn(() => ({ emit: jest.fn() })),
      } as unknown as Socket & { data: { userId?: string; activeArenaCoupleId?: string } };
      return socket;
    };

    const rahulSock = makeSocket(rahul.id);
    const priyaSock = makeSocket(priya.id);
    const outsiderSock = makeSocket(outsider.id);
    const sockets = [rahulSock, priyaSock];
    const emitted: Array<{ room: string; event: string; payload: unknown }> = [];

    (gateway as unknown as { server: unknown }).server = {
      in: jest.fn((room: string) => ({
        fetchSockets: jest.fn(async () => sockets.filter((sock) => sock.rooms.has(room))),
      })),
      to: jest.fn((room: string) => ({
        emit: jest.fn((event: string, payload: unknown) => {
          emitted.push({ room, event, payload });
        }),
      })),
    };

    await expect(gateway.joinArena(outsiderSock)).resolves.toEqual({ ok: false });

    const priyaJoined = await gateway.joinArena(priyaSock);
    expect(priyaJoined).toMatchObject({
      ok: true,
      coupleId: couple.id,
      activeUserIds: [priya.id],
      moodByUserId: { [priya.id]: 'angry' },
    });

    const rahulJoined = await gateway.joinArena(rahulSock);
    expect(rahulJoined).toMatchObject({
      ok: true,
      coupleId: couple.id,
    });
    expect((rahulJoined as { activeUserIds?: string[] }).activeUserIds).toEqual(
      expect.arrayContaining([priya.id, rahul.id]),
    );

    const pillowRes = await gateway.handleArenaAction(priyaSock, { action: 'throw_pillow' });
    expect(pillowRes).toMatchObject({
      ok: true,
      event: { action: 'throw_pillow', senderUserId: priya.id, resolved: false },
    });
    expect(
      emitted.some(
        (entry) =>
          entry.room === `couple:${couple.id}:arena` &&
          entry.event === 'arena_action' &&
          (entry.payload as { action?: string }).action === 'throw_pillow',
      ),
    ).toBe(true);

    const coffeeRes = await gateway.handleArenaAction(rahulSock, { action: 'offer_coffee' });
    expect(coffeeRes).toMatchObject({
      ok: true,
      event: { action: 'offer_coffee', senderUserId: rahul.id, resolved: true },
    });
    expect((await users.findById(priya.id)).mood).toBe('calm');
    expect(emitted.some((entry) => entry.event === 'arena_resolved')).toBe(true);
    expect(emitted.some((entry) => entry.event === 'mood:updated')).toBe(true);
  });

  it('tracks multi-socket user presence and broadcasts partner:presence on connect/disconnect', async () => {
    const users = new UsersService(new InMemoryUsersRepository());
    const couples = new CouplesService(users, new InMemoryCouplesRepository());
    const rahul = await users.create({
      email: 'rahul-p@example.test',
      passwordHash: 'hash',
      displayName: 'Rahul',
      city: 'Delhi',
    });
    const priya = await users.create({
      email: 'priya-p@example.test',
      passwordHash: 'hash',
      displayName: 'Priya',
      city: 'Mumbai',
    });
    const code = await couples.generatePairingCode({ id: rahul.id, email: rahul.email });
    const couple = await couples.connect({ id: priya.id, email: priya.email }, code.pairingCode);

    const gateway = new MessagesGateway({} as JwtService, couples, users);
    const emitted: Array<{ room: string; event: string; payload: unknown }> = [];
    (gateway as unknown as { server: unknown }).server = {
      to: jest.fn((room: string) => ({
        emit: jest.fn((event: string, payload: unknown) => {
          emitted.push({ room, event, payload });
        }),
      })),
    };

    const sock1 = {
      id: 'sock-1',
      data: { userId: rahul.id },
      join: jest.fn(),
      emit: jest.fn(),
      to: jest.fn(() => ({ emit: jest.fn() })),
    } as unknown as Socket & { data: { userId?: string } };
    const sock2 = {
      id: 'sock-2',
      data: { userId: rahul.id },
      join: jest.fn(),
      emit: jest.fn(),
      to: jest.fn(() => ({ emit: jest.fn() })),
    } as unknown as Socket & { data: { userId?: string } };

    expect(gateway.isUserOnline(rahul.id)).toBe(false);
    await gateway.handleConnection(sock1);
    expect(gateway.isUserOnline(rahul.id)).toBe(true);
    await gateway.handleConnection(sock2);
    expect(gateway.isUserOnline(rahul.id)).toBe(true);

    // Disconnecting first of two sockets must keep Rahul online
    gateway.handleDisconnect(sock1);
    expect(gateway.isUserOnline(rahul.id)).toBe(true);

    // Disconnecting last socket transitions Rahul offline and broadcasts to couple room
    gateway.handleDisconnect(sock2);
    await new Promise((r) => setTimeout(r, 10));
    expect(gateway.isUserOnline(rahul.id)).toBe(false);
    expect(emitted).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          room: `couple:${couple.id}`,
          event: 'partner:presence',
          payload: expect.objectContaining({ userId: rahul.id, online: true }),
        }),
        expect.objectContaining({
          room: `couple:${couple.id}`,
          event: 'partner:presence',
          payload: expect.objectContaining({ userId: rahul.id, online: false }),
        }),
      ]),
    );

    // Joining couple emits partner current presence directly to the joining client
    await gateway.handleConnection(sock1);
    const priyaJoinSock = {
      id: 'sock-priya',
      data: { userId: priya.id },
      join: jest.fn(),
      emit: jest.fn(),
      to: jest.fn(() => ({ emit: jest.fn() })),
    } as unknown as Socket & { data: { userId?: string } };
    await gateway.joinCouple(priyaJoinSock);
    expect(priyaJoinSock.emit).toHaveBeenCalledWith(
      'partner:presence',
      expect.objectContaining({ userId: rahul.id, online: true }),
    );
  });
});
