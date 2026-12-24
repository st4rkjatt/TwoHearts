import { InMemoryCouplesRepository } from '../couples/couples.repository';
import { CouplesService } from '../couples/couples.service';
import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { OFFLINE_GRACE_MS, TalkPresenceService } from './talk-presence.service';
import {
  InMemoryTalkSessionsRepository,
  MongoTalkSessionsRepository,
} from './talk-sessions.repository';
import { AWAY_MS, ENTER_MS, LEAVE_MS, leftByItself, type TalkVisit } from './talk-visits';
import { PublicTalkState, TalkService } from './talk.service';
import { TalkGateway } from './talk.gateway';

const START = new Date('2026-12-02T10:00:00.000Z');
const auth = (id: string) => ({ id, email: `${id}@example.test` });
const later = (ms: number) => jest.setSystemTime(Date.now() + ms);
const iso = (ms = 0) => new Date(START.getTime() + ms).toISOString();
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
  const sockets = new Map<string, { data: { activeTalkCoupleId?: string } }[]>();
  gateway.afterInit({
    in: (room: string) => ({ fetchSockets: async () => sockets.get(room) ?? [] }),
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
  const aman = (await create('Aman')).id;
  const priya = (await create('Priya')).id;
  const couple = await couples.connect(
    auth(priya),
    (await couples.generatePairingCode(auth(aman))).pairingCode,
  );
  const socket = (userId: string) => ({ data: { userId } }) as never;
  const body = (over: object = {}) => ({ clientActionId: action(), coupleId: couple.id, ...over });
  const knock = (who: string, id = action()) =>
    gateway.knock(socket(who), body({ clientActionId: id }));
  const answer = (visitId: string) =>
    gateway.respond(socket(priya), body({ visitId, answer: 'accept' }));
  const leave = (who: string, visitId: string) =>
    gateway.leaveVisit(socket(who), body({ visitId }));
  /** In Talk, in the app elsewhere, or gone; then presence settles as it does for real. */
  const where = async (who: string, place: 'talk' | 'app' | 'gone', at?: Date) => {
    sockets.set(
      `user:${who}`,
      place === 'gone'
        ? []
        : [{ data: { activeTalkCoupleId: place === 'talk' ? couple.id : undefined } }],
    );
    await presence.announce(who, at);
  };
  /** The connection goes: presence waits a few seconds before it tells anyone. */
  const drop = async (who: string) => {
    sockets.set(`user:${who}`, []);
    presence.disconnected(who);
  };
  const session = () => talk.getSession(auth(aman));
  const visit = async () => (await session()).visit;
  const states = () => sent.filter(({ event }) => event === 'talk:state');
  await where(aman, 'talk');
  await where(priya, 'talk');
  return {
    aman,
    priya,
    couple,
    gateway,
    socket,
    knock,
    answer,
    leave,
    where,
    drop,
    session,
    visit,
    states,
    sent,
  };
}

/** Aman has come in and they stand together. */
async function together() {
  const t = await build();
  const id = action();
  await t.knock(t.aman, id);
  await t.answer(id);
  later(ENTER_MS);
  t.sent.length = 0;
  return { t, id };
}

beforeEach(() => jest.useFakeTimers({ now: START }));
afterEach(() => jest.useRealTimers());

describe('out of Talk during a visit (T5.8)', () => {
  it.each(['priya', 'aman'] as const)(
    'ends it five minutes after %s left, on both phones, with nobody doing anything',
    async (who) => {
      const { t } = await together();
      for (const place of ['app', 'gone'] as const) {
        const { t: fresh } = place === 'app' ? { t } : await together();
        await fresh.where(fresh[who], place);
        const told = fresh.states();
        expect(told.map(({ to }) => to).sort()).toEqual(
          [`user:${fresh.aman}`, `user:${fresh.priya}`].sort(),
        );
        const leftAt = Date.now();
        expect(told[0]?.payload.visit).toMatchObject({
          state: 'together',
          until: new Date(leftAt + AWAY_MS).toISOString(),
        });
        later(AWAY_MS - 1);
        expect((await fresh.visit())?.state).toBe('together');
        later(1);
        expect(await fresh.visit()).toMatchObject({
          state: 'leaving',
          since: new Date(leftAt + AWAY_MS).toISOString(),
          until: new Date(leftAt + AWAY_MS + LEAVE_MS).toISOString(),
        });
        later(LEAVE_MS);
        expect(await fresh.visit()).toBeNull();
      }
    },
  );

  it('goes on when they come back in time, and says so to both', async () => {
    const { t } = await together();
    await t.where(t.priya, 'gone');
    later(AWAY_MS - 1000);
    await t.where(t.priya, 'talk');
    const told = t.states().at(-1)?.payload.visit;
    expect(told?.state).toBe('together');
    expect(told?.until).toBeUndefined();
    later(10 * AWAY_MS);
    expect((await t.visit())?.state).toBe('together');
  });

  it('counts from when the connection went, not from when that was noticed', async () => {
    const { t } = await together();
    const dropped = new Date(Date.now() - 5000);
    await t.where(t.priya, 'gone', dropped);
    expect(t.states()[0]?.payload.visit?.until).toBe(
      new Date(dropped.getTime() + AWAY_MS).toISOString(),
    );
  });

  it('keeps the first moment when someone goes further away', async () => {
    const { t } = await together();
    await t.where(t.priya, 'app');
    const first = t.states()[0]?.payload.visit?.until;
    later(20_000);
    await t.where(t.priya, 'gone');
    // One state, to both of them, from the first step out only.
    expect(t.states()).toHaveLength(2);
    expect((await t.session()).visit?.until).toBe(first);
  });

  it('goes by whoever left first when both are away', async () => {
    const { t } = await together();
    await t.where(t.aman, 'gone');
    const first = Date.now();
    later(30_000);
    await t.where(t.priya, 'gone');
    expect((await t.visit())?.until).toBe(new Date(first + AWAY_MS).toISOString());
  });

  it('counts from "Come in" for someone who left while knocking', async () => {
    const t = await build();
    const id = action();
    await t.knock(t.aman, id);
    await t.where(t.aman, 'gone');
    later(25_000);
    await t.answer(id);
    later(ENTER_MS);
    expect((await t.visit())?.until).toBe(iso(25_000 + AWAY_MS));
  });

  it('stays quiet once a knock was not let in', async () => {
    const t = await build();
    const id = action();
    await t.knock(t.aman, id);
    await t.gateway.respond(t.socket(t.priya), {
      clientActionId: action(),
      coupleId: t.couple.id,
      visitId: id,
      answer: 'decline',
    });
    t.sent.length = 0;
    await t.where(t.aman, 'gone');
    expect(t.states()).toEqual([]);
  });

  it('counts a lost connection from when it was lost, after the few seconds it may come back', async () => {
    const { t } = await together();
    const lost = Date.now();
    await t.drop(t.priya);
    expect(t.states()).toEqual([]);
    jest.advanceTimersByTime(OFFLINE_GRACE_MS);
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    await jest.runOnlyPendingTimersAsync();
    expect(t.states()[0]?.payload.visit?.until).toBe(new Date(lost + AWAY_MS).toISOString());
  });

  it('stays quiet when nobody is visiting', async () => {
    const t = await build();
    const before = (await t.session()).version;
    await t.where(t.priya, 'gone');
    await t.where(t.priya, 'talk');
    expect(t.states()).toEqual([]);
    expect((await t.session()).version).toBe(before);
  });

  it('is over for "End moment" too, once it ended by itself', async () => {
    const { t, id } = await together();
    await t.where(t.priya, 'gone');
    later(AWAY_MS + 1000);
    const version = (await t.session()).version;
    expect(await t.leave(t.aman, id)).toMatchObject({ ok: true, version });
  });

  it('lets nobody knock until they are home, then lets them', async () => {
    const { t } = await together();
    await t.where(t.priya, 'gone');
    later(AWAY_MS + 1000);
    expect(await t.knock(t.aman)).toMatchObject({ ok: false, code: 'VISIT_BUSY' });
    later(LEAVE_MS);
    expect(await t.knock(t.aman)).toMatchObject({ ok: true });
  });

  it('shows whoever comes back later that it is over', async () => {
    const { t } = await together();
    await t.where(t.priya, 'gone');
    later(AWAY_MS + LEAVE_MS + 5000);
    await t.where(t.priya, 'talk');
    expect(await t.visit()).toBeNull();
    // Coming back clears the mark, so the next visit starts clean.
    expect(t.states().at(-1)?.payload.visit).toBeNull();
  });
});

describe('when a visit ends by itself', () => {
  const visit: TalkVisit = {
    id: 'v1',
    guest: 'aman',
    host: 'priya',
    knockedAt: START,
    acceptedAt: new Date(START.getTime() + 10_000),
  };
  const at = (ms: number) => new Date(START.getTime() + ms);

  it('is never while nobody is away, or once it was ended or not let in', () => {
    expect(leftByItself(visit)).toBeUndefined();
    expect(leftByItself(visit, { rohan: at(20_000) })).toBeUndefined();
    expect(leftByItself({ ...visit, leftAt: at(30_000) }, { priya: at(20_000) })).toBeUndefined();
    const knocking: TalkVisit = { ...visit };
    delete knocking.acceptedAt;
    expect(leftByItself(knocking, { priya: at(20_000) })).toBeUndefined();
    expect(
      leftByItself({ ...visit, ended: { how: 'declined', at: at(5000) } }, { priya: at(20_000) }),
    ).toBeUndefined();
  });

  it('is five minutes after the first who left, counted from "Come in" at the earliest', () => {
    expect(leftByItself(visit, { priya: at(20_000) })).toEqual(at(20_000 + AWAY_MS));
    expect(leftByItself(visit, { aman: at(40_000), priya: at(30_000) })).toEqual(
      at(30_000 + AWAY_MS),
    );
    expect(leftByItself(visit, { aman: at(2000) })).toEqual(at(10_000 + AWAY_MS));
  });
});

describe('who is away, in MongoDB', () => {
  const chain = (value: unknown) => ({ lean: () => ({ exec: async () => value }) });

  it('marks the first moment only, and clears only a mark that is there', async () => {
    const findOneAndUpdate = jest
      .fn()
      .mockReturnValueOnce(chain({ coupleId: 'c1', version: 5, awaySince: { u1: START } }))
      .mockReturnValueOnce(chain(null));
    const repository = new MongoTalkSessionsRepository({ findOneAndUpdate } as never);
    expect(await repository.noteAway('c1', 'u1', START)).toMatchObject({
      version: 5,
      awaySince: { u1: START },
    });
    expect(await repository.noteAway('c1', 'u1', null)).toBeUndefined();
    expect(findOneAndUpdate.mock.calls.map(([filter, update]) => [filter, update])).toEqual([
      [
        { coupleId: 'c1', 'awaySince.u1': { $exists: false } },
        { $set: { 'awaySince.u1': START }, $inc: { version: 1 } },
      ],
      [
        { coupleId: 'c1', 'awaySince.u1': { $exists: true } },
        { $unset: { 'awaySince.u1': 1 }, $inc: { version: 1 } },
      ],
    ]);
  });

  it('never makes a field name out of something that is not an id', async () => {
    const repository = new MongoTalkSessionsRepository({ findOneAndUpdate: jest.fn() } as never);
    await expect(repository.noteAway('c1', 'a.b', START)).rejects.toThrow();
  });
});
