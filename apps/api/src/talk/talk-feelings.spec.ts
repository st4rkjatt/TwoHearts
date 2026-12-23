import { InMemoryCouplesRepository } from '../couples/couples.repository';
import { CouplesService } from '../couples/couples.service';
import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { FEELING_LIFETIME_MS, parseSetFeeling } from './talk-feelings';
import { STAGE_FEELING_IDS } from '../stage/stage-catalog.generated';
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
  const phone = (userId?: string) => {
    const socket = { data: { userId } };
    return (body: unknown) => gateway.setFeeling(socket as never, body);
  };
  const choose = (userId: string, feeling: string | null, over: object = {}) =>
    phone(userId)({ clientActionId: action(), coupleId: couple.id, feeling, ...over });
  const session = (userId: string) => talk.getSession(auth(userId));
  return {
    couples,
    sessions,
    talk,
    aman,
    priya,
    couple,
    create,
    pair,
    phone,
    choose,
    gateway,
    session,
    sent,
  };
}

describe('a live feeling', () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-01T10:00:00.000Z') }));
  afterEach(() => jest.useRealTimers());

  it.each(STAGE_FEELING_IDS)('restores %s on the other phone with the original start', async (feeling) => {
    const t = await build();
    const reply = await t.choose(t.aman.id, feeling);
    expect(reply.ok).toBe(true);
    expect(t.sent).toHaveLength(2);
    const shown = t.sent[0]!.payload.feelings[t.aman.id];
    expect(shown).toMatchObject({ feeling, since: new Date().toISOString() });
    expect(t.sent[1]!.payload.feelings[t.aman.id]).toEqual(shown);
    jest.advanceTimersByTime(1234);
    expect((await t.session(t.priya.id)).partner.feeling).toEqual(shown);
    expect((await t.session(t.aman.id)).me.feeling).toEqual(shown);
  });

  it('reaches both people of the couple, and nobody else', async () => {
    const t = await build();
    const reply = await t.choose(t.priya.id, 'missing');
    expect(reply).toEqual({ ok: true, version: 2, serverNow: '2026-12-01T10:00:00.000Z' });
    expect(new Set(t.sent.map(({ to }) => to))).toEqual(
      new Set([`user:${t.priya.id}`, `user:${t.aman.id}`]),
    );
    for (const { event, payload } of t.sent) {
      expect(event).toBe('talk:state');
      expect(payload).toEqual({
        coupleId: t.couple.id,
        version: 2,
        serverNow: '2026-12-01T10:00:00.000Z',
        feelings: {
          [t.priya.id]: {
            feeling: 'missing',
            since: '2026-12-01T10:00:00.000Z',
            expiresAt: '2026-12-01T14:00:00.000Z',
          },
        },
        flowers: {},
        pickedUp: {},
        visit: null,
        knockAgainAt: {},
      });
    }
  });

  it('is there for a partner who opens Talk later', async () => {
    const t = await build();
    await t.choose(t.priya.id, 'crying');
    expect((await t.session(t.aman.id)).partner.feeling?.feeling).toBe('crying');
    expect((await t.session(t.priya.id)).me.feeling?.feeling).toBe('crying');
    expect(await t.session(t.aman.id)).toMatchObject({ version: 2 });
    expect((await t.session(t.aman.id)).me).not.toHaveProperty('feeling');
  });

  it('is one per person: a new one replaces it, null takes it away', async () => {
    const t = await build();
    await t.choose(t.priya.id, 'sad');
    await t.choose(t.aman.id, 'bored');
    await t.choose(t.priya.id, 'missing');
    expect((await t.session(t.aman.id)).partner.feeling?.feeling).toBe('missing');
    await t.choose(t.priya.id, null);
    expect((await t.session(t.aman.id)).partner).not.toHaveProperty('feeling');
    expect((await t.session(t.aman.id)).me.feeling?.feeling).toBe('bored');
    expect(t.sent.map(({ payload }) => payload.version)).toEqual([2, 2, 3, 3, 4, 4, 5, 5]);
  });

  it('goes away by itself after four hours, for everyone', async () => {
    const t = await build();
    await t.choose(t.priya.id, 'sad');
    jest.setSystemTime(Date.now() + FEELING_LIFETIME_MS - 1);
    expect((await t.session(t.aman.id)).partner.feeling?.feeling).toBe('sad');
    jest.setSystemTime(Date.now() + 1);
    expect((await t.session(t.aman.id)).partner).not.toHaveProperty('feeling');
    expect((await t.session(t.priya.id)).me).not.toHaveProperty('feeling');
    await t.choose(t.aman.id, 'bored');
    expect(Object.keys(t.sent.at(-1)?.payload.feelings ?? {})).toEqual([t.aman.id]);
  });

  it('counts an action that is sent again only once, even after a newer one', async () => {
    const t = await build();
    const first = { clientActionId: action(), coupleId: t.couple.id, feeling: 'sad' };
    const send = t.phone(t.priya.id);
    await send(first);
    expect(await send(first)).toMatchObject({ ok: true, version: 2 });
    await t.choose(t.priya.id, 'missing');
    expect(await send(first)).toMatchObject({ ok: true, version: 3 });
    expect((await t.session(t.aman.id)).partner.feeling?.feeling).toBe('missing');
  });

  it('remembers only the latest actions', async () => {
    const t = await build();
    for (let i = 0; i < RECENT_ACTIONS + 5; i += 1) {
      await t.sessions.setFeeling({
        coupleId: (await t.sessions.ensure(t.couple.id)).coupleId,
        userId: t.priya.id,
        clientActionId: action(),
        feeling: null,
      });
    }
    const stored = (
      t.sessions as unknown as { sessions: Map<string, { recentActions: string[] }> }
    ).sessions.get(t.couple.id);
    expect(stored?.recentActions).toHaveLength(RECENT_ACTIONS);
  });

  it('keeps both when the two of them choose at the same moment', async () => {
    const t = await build();
    await Promise.all([t.choose(t.priya.id, 'missing'), t.choose(t.aman.id, 'sad')]);
    const { me, partner, version } = await t.session(t.priya.id);
    expect([me.feeling?.feeling, partner.feeling?.feeling, version]).toEqual(['missing', 'sad', 3]);
  });

  it('keeps the order of quick changes from one phone', async () => {
    const t = await build();
    const send = t.phone(t.priya.id);
    const set = (feeling: string | null) =>
      send({ clientActionId: action(), coupleId: t.couple.id, feeling });
    await Promise.all([set('sad'), set('bored'), set(null), set('crying')]);
    expect((await t.session(t.aman.id)).partner.feeling?.feeling).toBe('crying');
  });

  it.each([
    ['nothing', undefined],
    ['a text', 'missing'],
    ['an unknown feeling', { feeling: 'furious' }],
    ['a feeling that is not a text', { feeling: { $ne: null } }],
    ['no feeling at all', { feeling: undefined }],
    ['no couple', { coupleId: undefined }],
    ['an empty couple', { coupleId: '' }],
    ['a couple that is a query', { coupleId: { $gt: '' } }],
    ['no action id', { clientActionId: undefined }],
    ['a short action id', { clientActionId: 'x' }],
  ])('refuses %s', async (_name, over) => {
    const t = await build();
    const body =
      typeof over === 'object'
        ? { clientActionId: action(), coupleId: t.couple.id, feeling: 'sad', ...over }
        : over;
    expect(await t.phone(t.priya.id)(body)).toEqual({ ok: false, code: 'BAD_REQUEST' });
    expect(t.sent).toEqual([]);
  });

  it('slows down someone who changes it without end', async () => {
    const t = await build();
    const codes: unknown[] = [];
    for (let i = 0; i < 31; i += 1) codes.push(await t.choose(t.priya.id, 'sad'));
    expect(codes[29]).toMatchObject({ ok: true });
    expect(codes[30]).toEqual({ ok: false, code: 'TOO_FAST' });
    expect(await t.choose(t.aman.id, 'sad')).toMatchObject({ ok: true });
  });

  it('asks to try again when the database fails, and says nothing to anyone', async () => {
    const t = await build();
    jest.spyOn(t.sessions, 'setFeeling').mockRejectedValueOnce(new Error('db down'));
    expect(await t.choose(t.priya.id, 'sad')).toEqual({ ok: false, code: 'TRY_AGAIN' });
    expect(t.sent).toEqual([]);
    expect(await t.choose(t.priya.id, 'sad')).toMatchObject({ ok: true });
  });
});

describe('a feeling belongs to one couple', () => {
  it('needs a login and a connected partner', async () => {
    const t = await build();
    expect(await t.phone(undefined)({})).toEqual({ ok: false, code: 'NOT_SIGNED_IN' });
    const lone = await t.create('Lone');
    expect(await t.choose(lone.id, 'sad')).toEqual({ ok: false, code: 'NOT_CONNECTED' });
    expect(t.sent).toEqual([]);
  });

  it('cannot be set into another couple', async () => {
    const t = await build();
    const ravi = await t.create('Ravi');
    await t.pair(ravi, await t.create('Meera'));
    expect(await t.choose(ravi.id, 'sad')).toEqual({ ok: false, code: 'WRONG_COUPLE' });
    expect((await t.session(t.aman.id)).partner).not.toHaveProperty('feeling');
    expect(t.sent).toEqual([]);
  });

  it('ends with the couple, and a late retry never reaches a later partner', async () => {
    const t = await build();
    await t.choose(t.priya.id, 'missing');
    await t.couples.unpair(auth(t.priya.id));
    expect(await t.choose(t.priya.id, 'missing')).toEqual({ ok: false, code: 'NOT_CONNECTED' });

    const anika = await t.create('Anika');
    await t.pair(t.priya, anika);
    t.sent.length = 0;
    expect((await t.session(anika.id)).partner).not.toHaveProperty('feeling');
    // Still written for the old couple.
    expect(await t.choose(t.priya.id, 'missing')).toEqual({ ok: false, code: 'WRONG_COUPLE' });
    expect(t.sent).toEqual([]);

    await t.couples.unpair(auth(t.priya.id));
    await t.pair(t.priya, t.aman);
    expect((await t.session(t.aman.id)).partner).not.toHaveProperty('feeling');
  });

  it('tells nobody, and leaves nothing behind, when they unpair at that very moment', async () => {
    const t = await build();
    const real = t.sessions.setFeeling.bind(t.sessions);
    jest.spyOn(t.sessions, 'setFeeling').mockImplementationOnce(async (change) => {
      const result = await real(change);
      await t.couples.unpair(auth(t.aman.id));
      return result;
    });
    expect(await t.choose(t.priya.id, 'missing')).toEqual({ ok: false, code: 'NOT_CONNECTED' });
    expect(t.sent).toEqual([]);
    expect((await t.sessions.ensure(t.couple.id)).feelings).toEqual({});
  });

  it('leaves nothing behind when they unpair just before it is written', async () => {
    const t = await build();
    const real = t.sessions.ensure.bind(t.sessions);
    jest.spyOn(t.sessions, 'ensure').mockImplementationOnce(async (coupleId) => {
      await t.couples.unpair(auth(t.aman.id));
      return real(coupleId);
    });
    expect(await t.choose(t.priya.id, 'missing')).toEqual({ ok: false, code: 'NOT_CONNECTED' });
    expect(t.sent).toEqual([]);
    const stored = (t.sessions as unknown as { sessions: Map<string, unknown> }).sessions;
    expect(stored.has(t.couple.id)).toBe(false);
  });
});

describe('parseSetFeeling', () => {
  it.each([...STAGE_FEELING_IDS, null])(
    'takes %p',
    (feeling) => {
      const input = { clientActionId: 'a'.repeat(16), coupleId: 'c1', feeling };
      expect(parseSetFeeling(input)).toEqual(input);
    },
  );

  it('takes only what it knows', () => {
    const input = { clientActionId: 'a'.repeat(16), coupleId: 'c1', feeling: null };
    expect(parseSetFeeling({ ...input, userId: 'someone-else', version: 99 })).toEqual(input);
  });
});

describe('a feeling kept on, and teased', () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-01T10:00:00.000Z') }));
  afterEach(() => jest.useRealTimers());
  const DAY = 24 * 60 * 60 * 1000;

  it('stays for both past its usual time, with the same start, until it is taken away', async () => {
    const t = await build();
    await t.choose(t.priya.id, 'sad');
    jest.advanceTimersByTime(60_000);
    const socket = { data: { userId: t.priya.id } } as never;
    const keep = (on: unknown) =>
      t.gateway.keepFeeling(socket, { clientActionId: action(), coupleId: t.couple.id, keep: on });
    expect(await keep(true)).toMatchObject({ ok: true });
    expect(await keep('yes')).toEqual({ ok: false, code: 'BAD_REQUEST' });
    jest.setSystemTime(Date.now() + 30 * DAY);
    expect((await t.session(t.aman.id)).partner.feeling).toMatchObject({
      feeling: 'sad',
      since: '2026-12-01T10:00:00.000Z',
      kept: true,
    });
    expect(await keep(false)).toMatchObject({ ok: true });
    expect((await t.session(t.aman.id)).partner.feeling).not.toHaveProperty('kept');
    jest.setSystemTime(Date.now() + FEELING_LIFETIME_MS);
    expect((await t.session(t.aman.id)).partner).not.toHaveProperty('feeling');
    // Nothing on: nothing to keep.
    expect(await keep(true)).toMatchObject({ ok: true });
    expect((await t.session(t.aman.id)).partner).not.toHaveProperty('feeling');
  });

  it('a tease reaches only the partner who is in a mood', async () => {
    const t = await build();
    const tease = (userId: string | undefined, over: object = {}) =>
      t.gateway.tease({ data: { userId } } as never, {
        clientActionId: action(),
        coupleId: t.couple.id,
        ...over,
      });
    expect(await tease(t.aman.id)).toEqual({ ok: false });
    await t.choose(t.priya.id, 'angry');
    t.sent.length = 0;
    expect(await tease(t.aman.id)).toEqual({ ok: true });
    expect(t.sent).toEqual([
      {
        to: `user:${t.priya.id}`,
        event: 'talk:teased',
        payload: { id: expect.any(String), coupleId: t.couple.id, from: t.aman.id },
      },
    ]);
    expect(await tease(undefined)).toEqual({ ok: false });
    expect(await tease(t.aman.id, { coupleId: 'another' })).toEqual({ ok: false });
    const stranger = await t.create('Stranger');
    expect(await tease(stranger.id)).toEqual({ ok: false });
    for (let i = 0; i < 20; i += 1) await tease(t.aman.id);
    expect(await tease(t.aman.id)).toEqual({ ok: false });
  });
});
