import { InMemoryCouplesRepository } from '../couples/couples.repository';
import { CouplesService } from '../couples/couples.service';
import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { socketOptions } from '../messages/socket-origin';
import { ENDED_GRACE_MS, OFFLINE_GRACE_MS, TalkPresenceService } from './talk-presence.service';
import { TalkGateway } from './talk.gateway';

type Data = { userId?: string; activeTalkCoupleId?: string };
type Sent = { to: string; event: string; payload: { state: string; lastSeenAt?: string } };
const auth = (id: string) => ({ id, email: `${id}@example.test` });

async function build() {
  const users = new UsersService(new InMemoryUsersRepository());
  const couples = new CouplesService(users, new InMemoryCouplesRepository());
  const create = (displayName: string) =>
    users.create({
      email: `${displayName}@example.test`,
      passwordHash: 'synthetic-password-hash',
      displayName,
      city: 'Delhi',
    });
  const aman = await create('Aman');
  const priya = await create('Priya');
  const pair = async () =>
    couples.connect(auth(priya.id), (await couples.generatePairingCode(auth(aman.id))).pairingCode);
  const couple = await pair();

  const live = new Set<{ data: Data }>();
  const sent: Sent[] = [];
  const presence = new TalkPresenceService(couples, users);
  const gateway = new TalkGateway(couples, presence, {} as never);
  gateway.afterInit({
    in: (room: string) => ({
      fetchSockets: async () => [...live].filter(({ data }) => `user:${data.userId}` === room),
    }),
    to: (to: string) => ({
      emit: (event: string, payload: Sent['payload']) => sent.push({ to, event, payload }),
    }),
  } as never);

  const open = async (userId: string) => {
    const socket = { data: { userId } as Data };
    live.add(socket);
    await gateway.handleConnection(socket as never);
    return {
      socket,
      join: () => gateway.join(socket as never),
      leave: () => gateway.leave(socket as never),
      here: (active: boolean) => gateway.here(socket as never, { active }),
      drop: () => {
        live.delete(socket);
        gateway.handleDisconnect(socket as never);
      },
    };
  };
  const toldPriya = () =>
    sent.filter(({ to }) => to === `user:${priya.id}`).map(({ payload }) => payload.state);
  const seen = () => presence.presenceOf(aman.id, couple.id);
  return { users, couples, couple, aman, priya, presence, sent, open, toldPriya, seen };
}

describe('Talk presence', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-12-01T10:00:00.000Z') });
  });
  afterEach(() => jest.useRealTimers());
  const pass = (ms: number) => jest.advanceTimersByTimeAsync(ms);

  it('moves from online to in Talk, back to online, then to last seen', async () => {
    const t = await build();
    const phone = await t.open(t.aman.id);
    expect(await t.seen()).toEqual({ state: 'online' });
    await phone.join();
    expect(await t.seen()).toEqual({ state: 'in_talk' });
    await phone.leave();
    expect(await t.seen()).toEqual({ state: 'online' });
    phone.drop();
    await pass(OFFLINE_GRACE_MS);
    expect(t.toldPriya()).toEqual(['online', 'in_talk', 'online', 'offline']);
    expect(t.sent.at(-1)?.payload.lastSeenAt).toBe('2026-12-01T10:00:00.000Z');
  });

  it('counts last seen from when the connection was lost, not when it was noticed', async () => {
    const t = await build();
    const phone = await t.open(t.aman.id);
    await pass(60_000);
    phone.drop();
    await pass(20 * 60_000);
    expect(await t.seen()).toEqual({ state: 'offline', lastSeenAt: '2026-12-01T10:01:00.000Z' });
  });

  it('says nothing about a short drop that ends back in Talk', async () => {
    const t = await build();
    const phone = await t.open(t.aman.id);
    await phone.join();
    t.sent.length = 0;
    phone.drop();
    await pass(1300);
    const again = await t.open(t.aman.id);
    await again.join();
    await pass(OFFLINE_GRACE_MS * 2);
    expect(new Set(t.toldPriya())).toEqual(new Set(['in_talk']));
  });

  it('notices when a short drop does not come back to Talk', async () => {
    const t = await build();
    const phone = await t.open(t.aman.id);
    await phone.join();
    phone.drop();
    await pass(1000);
    await t.open(t.aman.id);
    await pass(OFFLINE_GRACE_MS);
    expect(t.toldPriya().at(-1)).toBe('online');
  });

  it('stays online while a second phone is still connected', async () => {
    const t = await build();
    const first = await t.open(t.aman.id);
    const second = await t.open(t.aman.id);
    await second.join();
    first.drop();
    await pass(OFFLINE_GRACE_MS);
    expect(await t.seen()).toEqual({ state: 'in_talk' });
    second.drop();
    await pass(OFFLINE_GRACE_MS);
    expect((await t.seen()).state).toBe('offline');
  });

  it('keeps last seen private when the person chose so', async () => {
    const t = await build();
    await t.users.updateById(t.aman.id, { shareLastSeen: false });
    const phone = await t.open(t.aman.id);
    phone.drop();
    await pass(OFFLINE_GRACE_MS);
    expect(await t.seen()).toEqual({ state: 'offline' });
    expect(t.sent.at(-1)?.payload).not.toHaveProperty('lastSeenAt');
  });

  it('never invents a last seen for someone who was never connected', async () => {
    const t = await build();
    expect(await t.seen()).toEqual({ state: 'offline' });
  });

  it('tells the partner only, and nobody after unpairing', async () => {
    const t = await build();
    const phone = await t.open(t.aman.id);
    await phone.join();
    expect(new Set(t.sent.map(({ to }) => to))).toEqual(new Set([`user:${t.priya.id}`]));
    await t.couples.unpair(auth(t.priya.id));
    t.sent.length = 0;
    await phone.leave();
    phone.drop();
    await pass(OFFLINE_GRACE_MS);
    expect(t.sent).toEqual([]);
  });

  it('does not count Talk with a former partner as Talk with a new one', async () => {
    const t = await build();
    const phone = await t.open(t.aman.id);
    await phone.join();
    expect((await t.presence.presenceOf(t.aman.id, 'another-couple')).state).toBe('online');
  });

  it('refuses to join without a connected partner or a login', async () => {
    const t = await build();
    const phone = await t.open(t.aman.id);
    await t.couples.unpair(auth(t.priya.id));
    await expect(phone.join()).resolves.toEqual({ ok: false, code: 'NOT_CONNECTED' });
    phone.socket.data.userId = undefined;
    await expect(phone.join()).resolves.toEqual({ ok: false, code: 'NOT_SIGNED_IN' });
  });

  it('answers a join with where the partner is', async () => {
    const t = await build();
    const hers = await t.open(t.priya.id);
    await hers.join();
    const his = await t.open(t.aman.id);
    await expect(his.join()).resolves.toMatchObject({
      ok: true,
      coupleId: t.couple.id,
      partner: { state: 'in_talk' },
    });
  });

  it('ends where the last action left it, even when they arrive together', async () => {
    const t = await build();
    const phone = await t.open(t.aman.id);
    await Promise.all([phone.join(), phone.leave(), phone.join()]);
    expect((await t.seen()).state).toBe('in_talk');
    await Promise.all([phone.leave(), phone.join(), phone.leave()]);
    expect((await t.seen()).state).toBe('online');
  });

  it('remembers last seen when the server stops during the grace time', async () => {
    const t = await build();
    const phone = await t.open(t.aman.id);
    await pass(60_000);
    phone.drop();
    await t.presence.beforeApplicationShutdown();
    expect((await t.users.findById(t.aman.id)).lastSeenAt?.toISOString()).toBe(
      '2026-12-01T10:01:00.000Z',
    );
  });

  it('keeps the connection when the database is down', async () => {
    const t = await build();
    jest.spyOn(t.users, 'updateById').mockRejectedValue(new Error('db down'));
    await expect(t.open(t.aman.id)).resolves.toBeDefined();
  });

  it('is away soon after the app leaves the screen, though the connection still stands', async () => {
    const t = await build();
    const phone = await t.open(t.aman.id);
    await phone.join();
    await phone.here(false);
    await pass(OFFLINE_GRACE_MS - 1);
    expect(t.toldPriya().at(-1)).toBe('in_talk');
    await pass(1);
    expect(t.toldPriya().at(-1)).toBe('offline');
    await phone.here(true);
    expect(await t.seen()).toEqual({ state: 'in_talk' });
    expect(t.toldPriya().at(-1)).toBe('in_talk');
  });

  it('says nothing when the app only blinked, as for a permission question', async () => {
    const t = await build();
    const phone = await t.open(t.aman.id);
    const before = t.toldPriya().length;
    await phone.here(false);
    await pass(1000);
    await phone.here(true);
    await pass(OFFLINE_GRACE_MS * 2);
    expect(
      t
        .toldPriya()
        .slice(before)
        .every((state) => state === 'online'),
    ).toBe(true);
  });

  it('stays there while a second phone is open, and tells of the canvas beside the state', async () => {
    const t = await build();
    const phone = await t.open(t.aman.id);
    const tablet = await t.open(t.aman.id);
    await phone.here(false);
    await pass(OFFLINE_GRACE_MS);
    expect(await t.seen()).toEqual({ state: 'online' });
    Object.assign(tablet.socket.data, {
      activeDrawingCoupleId: t.couple.id,
      activeDrawingStreamId: 's1',
    });
    expect(await tablet.here(true)).toMatchObject({ ok: true, partner: { state: 'offline' } });
    expect(await t.seen()).toEqual({ state: 'online', drawing: true });
  });

  it('hears of a lost network within 15 seconds', () => {
    const { pingInterval, pingTimeout } = socketOptions;
    expect(pingInterval + pingTimeout + ENDED_GRACE_MS).toBeLessThanOrEqual(15_000);
  });

  it('never gives away the time of someone who does not share it', async () => {
    const t = await build();
    await t.users.updateById(t.aman.id, { shareLastSeen: false });
    const phone = await t.open(t.aman.id);
    phone.drop();
    await pass(OFFLINE_GRACE_MS);
    expect(await t.seen()).toEqual({ state: 'offline' });
    expect(await t.couples.sharesLastSeen(t.aman.id)).toBe(false);
  });
});
