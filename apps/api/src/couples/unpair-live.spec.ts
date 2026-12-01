import type { JwtService } from '@nestjs/jwt';

import { MessagesGateway } from '../messages/messages.gateway';
import { InMemoryTalkSessionsRepository } from '../talk/talk-sessions.repository';
import { TalkPresenceService } from '../talk/talk-presence.service';
import { TalkService } from '../talk/talk.service';
import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { InMemoryCouplesRepository } from './couples.repository';
import { CouplesService, PublicCouple } from './couples.service';

const auth = (id: string) => ({ id, email: `${id}@example.test` });

class FakeSocket {
  rooms = new Set<string>();
  heard: string[] = [];
  data: Record<string, unknown>;
  constructor(
    readonly id: string,
    userId: string,
    private readonly all: Set<FakeSocket>,
  ) {
    this.data = { userId };
    this.rooms.add(`user:${userId}`);
    all.add(this);
  }
  async join(room: string) {
    this.rooms.add(room);
  }
  async leave(room: string) {
    this.rooms.delete(room);
  }
  emit = jest.fn();
  to(room: string) {
    return {
      emit: (event: string) => {
        for (const other of this.all)
          if (other !== this && other.rooms.has(room)) other.heard.push(event);
      },
    };
  }
  get coupleRooms() {
    return [...this.rooms].filter((room) => room.startsWith('couple:'));
  }
}

async function build() {
  const users = new UsersService(new InMemoryUsersRepository());
  const gatewayRef: { current?: MessagesGateway } = {};
  const couples = new CouplesService(users, new InMemoryCouplesRepository(), undefined, {
    closeCouple: (id: string, members: string[]) => gatewayRef.current?.closeCouple(id, members),
    isUserOnline: () => true,
  } as never);
  const gateway = new MessagesGateway({} as JwtService, couples);
  gatewayRef.current = gateway;
  const sockets = new Set<FakeSocket>();
  const within = (rooms: string | string[]) =>
    [...sockets].filter((s) => [rooms].flat().some((room) => s.rooms.has(room)));
  Object.defineProperty(gateway, 'server', {
    value: {
      to: (room: string) => ({
        emit: (event: string) => within(room).forEach((s) => s.heard.push(event)),
      }),
      in: (rooms: string | string[]) => ({
        fetchSockets: async () => within(rooms),
        socketsLeave: (leaving: string[]) =>
          within(rooms).forEach((s) => leaving.forEach((room) => s.rooms.delete(room))),
      }),
    },
  });
  const sessions = new InMemoryTalkSessionsRepository();
  const talk = new TalkService(couples, users, sessions, new TalkPresenceService(couples, users));
  talk.onModuleInit();

  const create = (displayName: string) =>
    users.create({
      email: `${displayName}@example.test`,
      passwordHash: 'synthetic-password-hash',
      displayName,
      city: 'Delhi',
    });
  const aman = await create('Aman');
  const priya = await create('Priya');
  const pair = async (a: { id: string }, b: { id: string }) =>
    couples.connect(auth(b.id), (await couples.generatePairingCode(auth(a.id))).pairingCode);
  const couple = await pair(aman, priya);
  let count = 0;
  const open = (userId: string) => new FakeSocket(`s${(count += 1)}`, userId, sockets);
  const joinAll = async (socket: FakeSocket) => {
    await gateway.joinCouple(socket as never);
    await gateway.joinDrawing(socket as never, { streamId: `d-${socket.id}` });
    await gateway.joinArena(socket as never);
  };
  return {
    users,
    couples,
    gateway,
    sessions,
    talk,
    aman,
    priya,
    couple,
    create,
    pair,
    open,
    joinAll,
  };
}

describe('unpairing while both are live', () => {
  it('takes every phone of both people out of every shared room and tells them', async () => {
    const t = await build();
    const phones = [t.open(t.aman.id), t.open(t.aman.id), t.open(t.priya.id)];
    for (const phone of phones) await t.joinAll(phone);
    expect(phones.at(-1)?.coupleRooms).toHaveLength(3);

    await t.couples.unpair(auth(t.priya.id));
    for (const phone of phones) {
      expect(phone.coupleRooms).toEqual([]);
      expect(phone.heard.filter((event) => event === 'couple:unpaired')).toHaveLength(1);
    }
  });

  it('delivers nothing of the old couple afterwards', async () => {
    const t = await build();
    const his = t.open(t.aman.id);
    const hers = t.open(t.priya.id);
    await t.joinAll(his);
    await t.joinAll(hers);
    await t.couples.unpair(auth(t.priya.id));
    hers.heard.length = 0;

    const id = t.couple.id;
    t.gateway.broadcastCreated(id, {} as never);
    t.gateway.broadcastDrawing(id, {});
    t.gateway.broadcastMoodUpdate(id, {} as never);
    t.gateway.broadcastCoupleInteraction(id, {} as never);
    await t.gateway.handleArenaAction(his as never, { action: 'throw_pillow' });
    await t.gateway.startLiveStroke(his as never, {
      streamId: `d-${his.id}`,
      strokeIndex: 0,
      stroke: { color: '#FF0000', width: 3, points: [{ x: 0.1, y: 0.1 }] },
    });
    expect(hers.heard).toEqual([]);
  });

  it('leaves other couples alone', async () => {
    const t = await build();
    const ravi = await t.create('Ravi');
    const meera = await t.create('Meera');
    await t.pair(ravi, meera);
    const other = t.open(ravi.id);
    await t.joinAll(other);
    await t.couples.unpair(auth(t.aman.id));
    expect(other.coupleRooms).toHaveLength(3);
    expect(other.heard).not.toContain('couple:unpaired');
  });

  it.each([
    ['couple', (g: MessagesGateway, s: FakeSocket) => g.joinCouple(s as never)],
    [
      'drawing',
      (g: MessagesGateway, s: FakeSocket) => g.joinDrawing(s as never, { streamId: 'd' }),
    ],
    ['arena', (g: MessagesGateway, s: FakeSocket) => g.joinArena(s as never)],
  ])('keeps out a %s join that started just before', async (_name, join) => {
    const t = await build();
    const phone = t.open(t.aman.id);
    const real = t.couples.getMyCouple.bind(t.couples);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let lookedUp: () => void = () => undefined;
    const started = new Promise<void>((resolve) => (lookedUp = resolve));
    jest
      .spyOn(t.couples, 'getMyCouple')
      .mockImplementationOnce(async (user): Promise<PublicCouple | null> => {
        const before = await real(user);
        lookedUp();
        await held;
        return before;
      });
    const joining = join(t.gateway, phone);
    await started;
    await t.couples.unpair(auth(t.priya.id));
    release();
    await expect(joining).resolves.toEqual({ ok: false });
    expect(phone.coupleRooms).toEqual([]);
    expect(phone.data.activeDrawingStreamId).toBeUndefined();
    expect(phone.data.activeArenaCoupleId).toBeUndefined();
  });

  it('empties the rooms even when a later step fails', async () => {
    const t = await build();
    const phone = t.open(t.aman.id);
    await t.joinAll(phone);
    jest.spyOn(t.users, 'updateById').mockRejectedValue(new Error('db down'));
    await expect(t.couples.unpair(auth(t.priya.id))).rejects.toThrow('db down');
    expect(phone.coupleRooms).toEqual([]);
  });

  it('removes the Talk session, and a failing cleanup does not stop the unpair', async () => {
    const t = await build();
    await t.talk.getSession(auth(t.aman.id));
    const remove = jest.spyOn(t.sessions, 'remove');
    t.couples.onUnpaired(() => {
      throw new Error('broken listener');
    });
    await expect(t.couples.unpair(auth(t.aman.id))).resolves.toEqual({ status: 'unpaired' });
    expect(remove).toHaveBeenCalledWith(t.couple.id);
  });

  it('lets the same phone join again after pairing with someone', async () => {
    const t = await build();
    const phone = t.open(t.aman.id);
    await t.joinAll(phone);
    await t.couples.unpair(auth(t.aman.id));
    const next = await t.pair(t.aman, await t.create('Anika'));
    await expect(t.gateway.joinCouple(phone as never)).resolves.toEqual({
      ok: true,
      coupleId: next.id,
    });
    expect(phone.coupleRooms).toEqual([`couple:${next.id}`]);
  });
});
