import { InMemoryCouplesRepository } from '../couples/couples.repository';
import { CouplesService } from '../couples/couples.service';
import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { GIFTS, parsePickUpFlower, parseSendFlower, PICKUP_MOMENT_MS } from './talk-flowers';
import { TalkPresenceService } from './talk-presence.service';
import { InMemoryTalkSessionsRepository, RECENT_ACTIONS } from './talk-sessions.repository';
import { PublicTalkState, TalkService } from './talk.service';
import { TalkGateway } from './talk.gateway';

const auth = (id: string) => ({ id, email: `${id}@example.test` });
let actions = 0;
const action = () => `action-${String((actions += 1)).padStart(12, '0')}`;

async function build() {
  const users = new UsersService(new InMemoryUsersRepository());
  const couples = new CouplesService(users, new InMemoryCouplesRepository());
  const sessions = new InMemoryTalkSessionsRepository();
  const presence = new TalkPresenceService(couples, users);
  const talk = new TalkService(couples, users, sessions, presence);
  talk.onModuleInit();
  const gateway = new TalkGateway(couples, presence, talk);
  const sent: { to: string; event: string; payload: PublicTalkState }[] = [];
  gateway.afterInit({
    in: () => ({ fetchSockets: async () => [] }),
    to: (to: string) => ({
      emit: (event: string, payload: PublicTalkState) => sent.push({ to, event, payload }),
    }),
  } as never);
  const create = (name: string) =>
    users.create({
      email: `${name}@example.test`,
      passwordHash: 'synthetic-password-hash',
      displayName: name,
      city: 'Delhi',
    });
  const pair = async (a: { id: string }, b: { id: string }) =>
    couples.connect(auth(b.id), (await couples.generatePairingCode(auth(a.id))).pairingCode);
  const aman = await create('Aman');
  const priya = await create('Priya');
  const couple = await pair(aman, priya);
  const socket = (userId?: string) => ({ data: { userId } }) as never;
  const send = (userId: string, over: object = {}) =>
    gateway.sendFlower(socket(userId), {
      clientActionId: action(),
      coupleId: couple.id,
      ...over,
    });
  const pickUp = (userId: string, flowerId: string, over: object = {}) =>
    gateway.pickUpFlower(socket(userId), {
      clientActionId: action(),
      coupleId: couple.id,
      flowerId,
      ...over,
    });
  const session = (userId: string) => talk.getSession(auth(userId));
  const waiting = async (userId: string) => (await session(aman.id)).flowers[userId]?.id;
  return {
    couples,
    sessions,
    gateway,
    aman,
    priya,
    couple,
    create,
    pair,
    socket,
    send,
    pickUp,
    session,
    waiting,
    sent,
  };
}

beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-01T10:00:00.000Z') }));
afterEach(() => jest.useRealTimers());

describe('sending a rose', () => {
  it('puts it in the room of the partner and tells the two of them only', async () => {
    const t = await build();
    const id = action();
    expect(await t.send(t.aman.id, { clientActionId: id })).toEqual({
      ok: true,
      version: 2,
      serverNow: '2026-12-01T10:00:00.000Z',
    });
    expect(new Set(t.sent.map(({ to }) => to))).toEqual(
      new Set([`user:${t.aman.id}`, `user:${t.priya.id}`]),
    );
    for (const { event, payload } of t.sent) {
      expect(event).toBe('talk:state');
      expect(payload.flowers).toEqual({
        [t.priya.id]: { id, sentAt: '2026-12-01T10:00:00.000Z', item: 'rose' },
      });
    }
  });

  it('waits for someone who is away, however long', async () => {
    const t = await build();
    await t.send(t.aman.id);
    jest.setSystemTime(Date.now() + 30 * 24 * 3_600_000);
    const { flowers, me } = await t.session(t.priya.id);
    expect(flowers[me.id]?.sentAt).toBe('2026-12-01T10:00:00.000Z');
  });

  it('lets one wait at a time, and says how it really is', async () => {
    const t = await build();
    const id = action();
    await t.send(t.aman.id, { clientActionId: id });
    t.sent.length = 0;
    const again = await t.send(t.aman.id);
    expect(again).toMatchObject({ ok: false, code: 'FLOWER_WAITING', state: { version: 2 } });
    expect(await t.waiting(t.priya.id)).toBe(id);
    expect(t.sent).toEqual([]);
  });

  it('can wait for both of them at the same time', async () => {
    const t = await build();
    const replies = await Promise.all([t.send(t.aman.id), t.send(t.priya.id)]);
    expect(replies.every(({ ok }) => ok)).toBe(true);
    const { flowers, version } = await t.session(t.aman.id);
    expect(Object.keys(flowers).sort()).toEqual([t.aman.id, t.priya.id].sort());
    expect(version).toBe(3);
  });

  it('counts a send that comes again only once, even long after it was picked up', async () => {
    const t = await build();
    const id = action();
    const again = () => t.send(t.aman.id, { clientActionId: id });
    await again();
    expect(await again()).toMatchObject({ ok: true, version: 2 });
    await t.pickUp(t.priya.id, id);
    for (let i = 0; i < RECENT_ACTIONS + 1; i += 1) {
      await t.sessions.setFeeling({
        coupleId: t.couple.id,
        userId: t.aman.id,
        clientActionId: action(),
        feeling: null,
      });
    }
    expect(await again()).toMatchObject({ ok: true });
    expect(await t.waiting(t.priya.id)).toBeUndefined();
  });

  it('may be followed by another once it was picked up', async () => {
    const t = await build();
    const [first, second] = [action(), action()];
    await t.send(t.aman.id, { clientActionId: first });
    await t.pickUp(t.priya.id, first);
    expect(await t.send(t.aman.id, { clientActionId: second })).toMatchObject({ ok: true });
    expect(await t.waiting(t.priya.id)).toBe(second);
  });
});

describe('picking a rose up', () => {
  const withRose = async () => {
    const t = await build();
    const id = action();
    await t.send(t.aman.id, { clientActionId: id });
    t.sent.length = 0;
    return { t, id };
  };

  it('takes it away and tells both when it happened', async () => {
    const { t, id } = await withRose();
    expect(await t.pickUp(t.priya.id, id)).toMatchObject({ ok: true, version: 3 });
    expect(t.sent).toHaveLength(2);
    for (const { payload } of t.sent) {
      expect(payload.flowers).toEqual({});
      expect(payload.pickedUp).toEqual({
        [t.priya.id]: { id, at: '2026-12-01T10:00:00.000Z', item: 'rose' },
      });
    }
  });

  it('happens once, however often and from however many phones', async () => {
    const { t, id } = await withRose();
    const replies = await Promise.all([1, 2, 3].map(() => t.pickUp(t.priya.id, id)));
    expect(replies.filter(({ ok }) => ok)).toHaveLength(1);
    expect(replies.filter((r) => !r.ok && r.code === 'FLOWER_GONE')).toHaveLength(2);
    expect((await t.session(t.priya.id)).version).toBe(3);
  });

  it('counts the same action that comes again as done', async () => {
    const { t, id } = await withRose();
    const clientActionId = action();
    await t.pickUp(t.priya.id, id, { clientActionId });
    expect(await t.pickUp(t.priya.id, id, { clientActionId })).toMatchObject({
      ok: true,
      version: 3,
    });
  });

  it('is only for the one it was sent to', async () => {
    const { t, id } = await withRose();
    expect(await t.pickUp(t.aman.id, id)).toMatchObject({ ok: false, code: 'FLOWER_GONE' });
    expect(await t.waiting(t.priya.id)).toBe(id);
    expect(t.sent).toEqual([]);
  });

  it('never takes a newer rose with an old tap', async () => {
    const { t, id } = await withRose();
    await t.pickUp(t.priya.id, id);
    const next = action();
    await t.send(t.aman.id, { clientActionId: next });
    expect(await t.pickUp(t.priya.id, id)).toMatchObject({ ok: false, code: 'FLOWER_GONE' });
    expect(await t.waiting(t.priya.id)).toBe(next);
  });

  it('is a moment: a phone that comes later is not shown it', async () => {
    const { t, id } = await withRose();
    await t.pickUp(t.priya.id, id);
    jest.setSystemTime(Date.now() + PICKUP_MOMENT_MS - 1);
    expect((await t.session(t.aman.id)).pickedUp).toHaveProperty(t.priya.id);
    jest.setSystemTime(Date.now() + 1);
    expect((await t.session(t.aman.id)).pickedUp).toEqual({});
  });

  it('leaves the feeling as it was', async () => {
    const { t, id } = await withRose();
    await t.gateway.setFeeling(t.socket(t.priya.id), {
      clientActionId: action(),
      coupleId: t.couple.id,
      feeling: 'missing',
    });
    await t.pickUp(t.priya.id, id);
    expect((await t.session(t.aman.id)).partner.feeling?.feeling).toBe('missing');
  });
});

describe('a rose belongs to one couple', () => {
  it('needs a login and a connected partner', async () => {
    const t = await build();
    expect(await t.gateway.sendFlower(t.socket(), {})).toEqual({
      ok: false,
      code: 'NOT_SIGNED_IN',
    });
    expect(await t.gateway.pickUpFlower(t.socket(), {})).toEqual({
      ok: false,
      code: 'NOT_SIGNED_IN',
    });
    const lone = await t.create('Lone');
    expect(await t.send(lone.id)).toEqual({ ok: false, code: 'NOT_CONNECTED' });
  });

  it('cannot be sent into, or taken from, another couple', async () => {
    const t = await build();
    const id = action();
    await t.send(t.aman.id, { clientActionId: id });
    t.sent.length = 0;
    const ravi = await t.create('Ravi');
    const theirs = await t.pair(ravi, await t.create('Meera'));
    expect(await t.send(ravi.id)).toEqual({ ok: false, code: 'WRONG_COUPLE' });
    expect(await t.pickUp(ravi.id, id)).toEqual({ ok: false, code: 'WRONG_COUPLE' });
    expect(await t.pickUp(ravi.id, id, { coupleId: theirs.id })).toMatchObject({
      ok: false,
      code: 'FLOWER_GONE',
      state: { coupleId: theirs.id, flowers: {} },
    });
    expect(await t.waiting(t.priya.id)).toBe(id);
    expect(t.sent).toEqual([]);
  });

  it('is gone with the couple, also for a new start with the same person', async () => {
    const t = await build();
    await t.send(t.aman.id);
    await t.couples.unpair(auth(t.priya.id));
    await t.pair(t.aman, t.priya);
    expect((await t.session(t.priya.id)).flowers).toEqual({});
    expect(await t.send(t.aman.id)).toEqual({ ok: false, code: 'WRONG_COUPLE' });
  });

  it('tells nobody, and leaves nothing behind, when they unpair at that very moment', async () => {
    const t = await build();
    const real = t.sessions.sendFlower.bind(t.sessions);
    jest.spyOn(t.sessions, 'sendFlower').mockImplementationOnce(async (input) => {
      const result = await real(input);
      await t.couples.unpair(auth(t.priya.id));
      return result;
    });
    expect(await t.send(t.aman.id)).toEqual({ ok: false, code: 'NOT_CONNECTED' });
    expect(t.sent).toEqual([]);
    expect((await t.sessions.ensure(t.couple.id)).flowers).toEqual({});
  });
});

describe('what a phone may ask for', () => {
  it.each([
    ['nothing', undefined],
    ['a text', 'rose'],
    ['no couple', { coupleId: undefined }],
    ['a couple that is a query', { coupleId: { $gt: '' } }],
    ['a short action id', { clientActionId: 'x' }],
    ['no rose', { flowerId: undefined }],
    ['a rose that is a query', { flowerId: { $ne: null } }],
    ['a rose with a path in its name', { flowerId: 'flowers.someone.else' }],
  ])('refuses %s', (_name, over) => {
    const good = { clientActionId: action(), coupleId: 'c1', flowerId: action() };
    expect(parsePickUpFlower(good)).toEqual(good);
    expect(
      parsePickUpFlower(typeof over === 'object' ? { ...good, ...over } : over),
    ).toBeUndefined();
  });

  it('slows down someone who taps without end', async () => {
    const t = await build();
    const codes: { ok: boolean; code?: string }[] = [];
    for (let i = 0; i < 31; i += 1) codes.push(await t.pickUp(t.priya.id, action()));
    expect(codes[29]?.code).toBe('FLOWER_GONE');
    expect(codes[30]?.code).toBe('TOO_FAST');
  });

  it('asks to try again when the database fails', async () => {
    const t = await build();
    jest.spyOn(t.sessions, 'sendFlower').mockRejectedValueOnce(new Error('db down'));
    expect(await t.send(t.aman.id)).toEqual({ ok: false, code: 'TRY_AGAIN' });
    expect(t.sent).toEqual([]);
  });
});

describe('sending something else', () => {
  it('keeps what it is, waiting and picked up', async () => {
    const t = await build();
    await t.send(t.aman.id, { item: 'tea' });
    const id = (await t.waiting(t.priya.id))!;
    expect((await t.session(t.priya.id)).flowers[t.priya.id]).toMatchObject({ id, item: 'tea' });
    t.sent.length = 0;
    expect(await t.pickUp(t.priya.id, id)).toMatchObject({ ok: true });
    expect(t.sent[0]!.payload.pickedUp[t.priya.id]).toMatchObject({ id, item: 'tea' });
  });

  it('refuses what cannot be sent', async () => {
    const t = await build();
    for (const item of ['car', 'toString', 7, false, {}]) {
      expect(await t.send(t.aman.id, { item })).toMatchObject({ ok: false });
    }
    expect(await t.waiting(t.priya.id)).toBeUndefined();
  });
});

it('takes everything the app can send, and nothing else', () => {
  const sent = (item: unknown) =>
    parseSendFlower({ clientActionId: action(), coupleId: 'couple-000000000001', item })?.item;
  for (const item of Object.keys(GIFTS)) expect(sent(item)).toBe(item);
  for (const item of [
    'maggi',
    'momos',
    'burger',
    'icecream',
    'teddy',
    'letter',
    'balloon',
    'pillow',
    'sorry',
  ]) {
    expect(Object.keys(GIFTS)).toContain(item);
  }
  expect(sent('car')).toBeUndefined();
});
