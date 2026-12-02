import { InMemoryCouplesRepository } from '../couples/couples.repository';
import { CouplesService } from '../couples/couples.service';
import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { TalkPresenceService } from './talk-presence.service';
import {
  InMemoryTalkSessionsRepository,
  MongoTalkSessionsRepository,
  RECENT_ACTIONS,
} from './talk-sessions.repository';
import {
  COOLDOWN_MS,
  ENDED_MOMENT_MS,
  ENTER_MS,
  KNOCK_MS,
  LEAVE_MS,
  parseVisitAction,
  parseVisitAnswer,
} from './talk-visits';
import { PublicTalkState, TalkService } from './talk.service';
import { TalkGateway } from './talk.gateway';

const START = new Date('2026-12-01T10:00:00.000Z');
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
  const aman = (await create('Aman')).id;
  const priya = (await create('Priya')).id;
  const couple = await pair({ id: aman }, { id: priya });
  const socket = (userId?: string) => ({ data: { userId } }) as never;
  const body = (over: object = {}) => ({
    clientActionId: action(),
    coupleId: couple.id,
    ...over,
  });
  const knock = (who: string, id = action()) =>
    gateway.knock(socket(who), body({ clientActionId: id }));
  const answer = (who: string, visitId: string, value: string, over: object = {}) =>
    gateway.respond(socket(who), body({ visitId, answer: value, ...over }));
  const cancel = (who: string, visitId: string, over: object = {}) =>
    gateway.cancelKnock(socket(who), body({ visitId, ...over }));
  const leave = (who: string, visitId: string, over: object = {}) =>
    gateway.leaveVisit(socket(who), body({ visitId, ...over }));
  const session = (who = aman) => talk.getSession(auth(who));
  const visit = async () => (await session()).visit;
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
    body,
    knock,
    answer,
    cancel,
    leave,
    session,
    visit,
    sent,
  };
}

/** Aman at Priya's door. */
async function atTheDoor() {
  const t = await build();
  const id = action();
  await t.knock(t.aman, id);
  t.sent.length = 0;
  return { t, id };
}

async function inside() {
  const { t, id } = await atTheDoor();
  await t.answer(t.priya, id, 'accept');
  t.sent.length = 0;
  return { t, id };
}

beforeEach(() => jest.useFakeTimers({ now: START }));
afterEach(() => jest.useRealTimers());

describe('how long a visit takes', () => {
  it('is as long as walking in on both phones, and as the app counts it', () => {
    expect(ENTER_MS).toBe(7000);
  });

  it('lets the guest walk out and get home before anyone can knock again', () => {
    expect(LEAVE_MS).toBe(13_000);
  });
});

describe('knocking', () => {
  it('tells the two of them, and says how long it waits', async () => {
    const t = await build();
    const id = action();
    expect(await t.knock(t.aman, id)).toEqual({ ok: true, version: 2, serverNow: iso() });
    expect(t.sent.map(({ to }) => to).sort()).toEqual([`user:${t.aman}`, `user:${t.priya}`].sort());
    for (const { event, payload } of t.sent) {
      expect(event).toBe('talk:state');
      expect(payload.visit).toEqual({
        id,
        guest: t.aman,
        host: t.priya,
        state: 'knocking',
        since: iso(),
        until: iso(KNOCK_MS),
        knockedAt: iso(),
      });
    }
  });

  it('waits thirty seconds, and then it is over without anyone doing anything', async () => {
    expect(KNOCK_MS).toBe(30_000);
    const { t } = await atTheDoor();
    later(KNOCK_MS - 1);
    expect((await t.visit())?.state).toBe('knocking');
    later(1);
    expect(await t.visit()).toMatchObject({ state: 'expired', since: iso(KNOCK_MS) });
    later(ENDED_MOMENT_MS);
    expect(await t.visit()).toBeNull();
    expect(t.sent).toEqual([]);
  });

  it('counts a knock that comes again once, also while it is answered', async () => {
    const { t, id } = await atTheDoor();
    expect(await t.knock(t.aman, id)).toMatchObject({ ok: true, version: 2 });
    await t.answer(t.priya, id, 'accept');
    expect(await t.knock(t.aman, id)).toMatchObject({ ok: true, version: 3 });
    expect((await t.visit())?.state).toBe('entering');
  });

  it('never comes back late, when other things happened since', async () => {
    const { t, id } = await atTheDoor();
    for (let i = 0; i < RECENT_ACTIONS + 1; i += 1) {
      await t.gateway.setFeeling(t.socket(t.priya), t.body({ feeling: null }));
    }
    expect(await t.knock(t.aman, id)).toMatchObject({ ok: true });
    await t.cancel(t.aman, id);
    const hers = action();
    await t.knock(t.priya, hers);
    await t.cancel(t.priya, hers);
    expect(await t.knock(t.priya, hers)).toMatchObject({ ok: true });
    const again = action();
    await t.knock(t.aman, again);
    await t.cancel(t.aman, again);
    expect(await t.knock(t.priya, hers)).toMatchObject({ ok: true });
    expect(await t.visit()).toMatchObject({ id: again, state: 'cancelled' });
  });

  it('is at one door at a time, whoever knocks', async () => {
    const { t, id } = await atTheDoor();
    for (const who of [t.aman, t.priya]) {
      expect(await t.knock(who)).toMatchObject({
        ok: false,
        code: 'VISIT_BUSY',
        state: { visit: { id, state: 'knocking' } },
      });
    }
    expect(t.sent).toEqual([]);
  });

  it('lets exactly one win when both knock at the same moment', async () => {
    const t = await build();
    const replies = await Promise.all([t.knock(t.aman), t.knock(t.priya)]);
    expect(replies.filter(({ ok }) => ok)).toHaveLength(1);
    expect(replies.find(({ ok }) => !ok)).toMatchObject({ code: 'VISIT_BUSY' });
  });

  it('may come again at once when nobody answered', async () => {
    const { t } = await atTheDoor();
    later(KNOCK_MS);
    expect(await t.knock(t.aman)).toMatchObject({ ok: true });
    expect((await t.visit())?.state).toBe('knocking');
  });

  it('is refused while they are together or on their way out', async () => {
    const { t, id } = await inside();
    for (const wait of [0, ENTER_MS, 3_600_000]) {
      later(wait);
      expect(await t.knock(t.priya)).toMatchObject({ code: 'VISIT_BUSY' });
    }
    await t.leave(t.aman, id);
    expect(await t.knock(t.priya)).toMatchObject({ code: 'VISIT_BUSY' });
    later(LEAVE_MS);
    expect(await t.knock(t.priya)).toMatchObject({ ok: true });
  });
});

describe('coming in', () => {
  it('plays on both phones from the same moment', async () => {
    const { t, id } = await atTheDoor();
    later(4000);
    expect(await t.answer(t.priya, id, 'accept')).toMatchObject({ ok: true, version: 3 });
    expect(t.sent).toHaveLength(2);
    for (const { payload } of t.sent) {
      expect(payload.visit).toMatchObject({
        state: 'entering',
        since: iso(4000),
        until: iso(4000 + ENTER_MS),
        acceptedAt: iso(4000),
        knockedAt: iso(),
      });
    }
    later(ENTER_MS);
    const { until, ...together } = (await t.visit()) ?? {};
    expect(together).toMatchObject({ state: 'together', since: iso(4000 + ENTER_MS) });
    expect(until).toBeUndefined();
  });

  it('is for the host to decide, not for the guest', async () => {
    const { t, id } = await atTheDoor();
    for (const value of ['accept', 'decline']) {
      expect(await t.answer(t.aman, id, value)).toMatchObject({ code: 'VISIT_GONE' });
    }
    expect((await t.visit())?.state).toBe('knocking');
  });

  it('is too late once the knock ran out', async () => {
    const { t, id } = await atTheDoor();
    later(KNOCK_MS - 1);
    const inTime = await t.answer(t.priya, id, 'accept');
    expect(inTime.ok).toBe(true);
    const other = await atTheDoor();
    for (const wait of [KNOCK_MS, ENDED_MOMENT_MS]) {
      later(wait);
      for (const value of ['accept', 'decline']) {
        expect(await other.t.answer(other.t.priya, other.id, value)).toMatchObject({
          ok: false,
          code: 'VISIT_EXPIRED',
        });
      }
    }
    // Nobody was told "not now".
    expect(await other.t.knock(other.t.aman)).toMatchObject({ ok: true });
  });

  it('is answered once: the first of two phones counts', async () => {
    const { t, id } = await atTheDoor();
    const replies = await Promise.all([
      t.answer(t.priya, id, 'accept'),
      t.answer(t.priya, id, 'decline'),
    ]);
    expect(replies[0].ok).toBe(true);
    expect(replies[1]).toMatchObject({ ok: false, code: 'VISIT_GONE' });
    const other = await atTheDoor();
    await other.t.answer(other.t.priya, other.id, 'decline');
    expect(await other.t.answer(other.t.priya, other.id, 'accept')).toMatchObject({
      code: 'VISIT_GONE',
    });
  });

  it('agrees with a second phone that says the same', async () => {
    const { t, id } = await atTheDoor();
    await t.answer(t.priya, id, 'accept');
    expect(await t.answer(t.priya, id, 'accept')).toMatchObject({ ok: true, version: 3 });
    const other = await atTheDoor();
    await other.t.answer(other.t.priya, other.id, 'decline');
    later(5000);
    expect(await other.t.answer(other.t.priya, other.id, 'decline')).toMatchObject({
      ok: true,
      version: 3,
    });
    expect(Object.values((await other.t.session()).knockAgainAt)).toEqual([iso(COOLDOWN_MS)]);
  });

  it('never answers another knock than the one that was seen', async () => {
    const { t, id } = await atTheDoor();
    await t.cancel(t.aman, id);
    const next = action();
    await t.knock(t.aman, next);
    expect(await t.answer(t.priya, id, 'accept')).toMatchObject({ code: 'VISIT_GONE' });
    expect(await t.visit()).toMatchObject({ id: next, state: 'knocking' });
  });
});

describe('not now', () => {
  it('ends the knock, and asks the guest to let it be for a minute', async () => {
    expect(COOLDOWN_MS).toBe(60_000);
    const { t, id } = await atTheDoor();
    expect(await t.answer(t.priya, id, 'decline')).toMatchObject({ ok: true });
    for (const { payload } of t.sent) {
      expect(payload.visit).toMatchObject({ state: 'declined', since: iso() });
      expect(payload.knockAgainAt).toEqual({ [t.aman]: iso(COOLDOWN_MS) });
    }
    expect(await t.knock(t.aman)).toMatchObject({ ok: false, code: 'VISIT_TOO_SOON' });
    later(COOLDOWN_MS - 1);
    expect(await t.knock(t.aman)).toMatchObject({ code: 'VISIT_TOO_SOON' });
    later(1);
    expect((await t.session()).knockAgainAt).toEqual({});
    expect(await t.knock(t.aman)).toMatchObject({ ok: true });
  });

  it('is shown for a moment only', async () => {
    const { t, id } = await atTheDoor();
    await t.answer(t.priya, id, 'decline');
    later(ENDED_MOMENT_MS - 1);
    expect((await t.visit())?.state).toBe('declined');
    later(1);
    expect(await t.visit()).toBeNull();
  });

  it('holds also after the other one came to visit in between', async () => {
    const { t, id } = await atTheDoor();
    await t.answer(t.priya, id, 'decline');
    const hers = action();
    expect(await t.knock(t.priya, hers)).toMatchObject({ ok: true });
    await t.cancel(t.priya, hers);
    expect(await t.knock(t.aman)).toMatchObject({ code: 'VISIT_TOO_SOON' });
  });

  it('does not count against one who was let in, or whom nobody answered', async () => {
    const { t, id } = await inside();
    await t.leave(t.priya, id);
    later(LEAVE_MS);
    const next = action();
    expect(await t.knock(t.aman, next)).toMatchObject({ ok: true });
    later(KNOCK_MS);
    expect(await t.knock(t.aman)).toMatchObject({ ok: true });
  });
});

describe('changing your mind at the door', () => {
  it('takes the knock back', async () => {
    const { t, id } = await atTheDoor();
    expect(await t.cancel(t.aman, id)).toMatchObject({ ok: true });
    expect(t.sent[0]?.payload.visit).toMatchObject({ state: 'cancelled' });
    expect(await t.answer(t.priya, id, 'accept')).toMatchObject({ code: 'VISIT_GONE' });
    expect(await t.cancel(t.aman, id)).toMatchObject({ ok: true, version: 3 });
    expect(await t.knock(t.aman)).toMatchObject({ ok: true });
  });

  it('is only for the guest, and only before the answer', async () => {
    const { t, id } = await atTheDoor();
    expect(await t.cancel(t.priya, id)).toMatchObject({ code: 'VISIT_GONE' });
    await t.answer(t.priya, id, 'accept');
    expect(await t.cancel(t.aman, id)).toMatchObject({ code: 'VISIT_GONE' });
    expect((await t.visit())?.state).toBe('entering');
    const other = await atTheDoor();
    later(KNOCK_MS);
    expect(await other.t.cancel(other.t.aman, other.id)).toMatchObject({ code: 'VISIT_EXPIRED' });
  });

  it('decides together with the answer who was first', async () => {
    const { t, id } = await atTheDoor();
    const replies = await Promise.all([t.cancel(t.aman, id), t.answer(t.priya, id, 'accept')]);
    expect(replies.filter(({ ok }) => ok)).toHaveLength(1);
  });
});

describe('ending the moment', () => {
  it.each(['aman', 'priya'] as const)('%s may, at any moment', async (who) => {
    for (const wait of [0, ENTER_MS - 1, ENTER_MS, 24 * 3_600_000]) {
      const { t, id } = await inside();
      later(wait);
      expect(await t.leave(t[who], id)).toMatchObject({ ok: true });
      expect(t.sent[0]?.payload.visit?.state).toBe('leaving');
      later(LEAVE_MS);
      expect(await t.visit()).toBeNull();
      jest.setSystemTime(START);
    }
  });

  it('happens once when both end it', async () => {
    const { t, id } = await inside();
    const replies = await Promise.all([t.leave(t.aman, id), t.leave(t.priya, id)]);
    expect(replies.every(({ ok }) => ok)).toBe(true);
    expect((await t.session()).version).toBe(4);
    later(LEAVE_MS + 5000);
    expect(await t.leave(t.aman, id)).toMatchObject({ ok: true, version: 4 });
  });

  it('needs a visit that began', async () => {
    const { t, id } = await atTheDoor();
    expect(await t.leave(t.aman, id)).toMatchObject({ code: 'VISIT_GONE' });
    expect(await t.leave(t.aman, action())).toMatchObject({ code: 'VISIT_GONE' });
    expect((await t.visit())?.state).toBe('knocking');
  });

  it('is possible however often one knocked', async () => {
    const { t, id } = await inside();
    for (let i = 0; i < 12; i += 1) await t.knock(t.aman);
    expect(await t.knock(t.aman)).toEqual({ ok: false, code: 'TOO_FAST' });
    expect(await t.leave(t.aman, id)).toMatchObject({ ok: true });
  });

  it('cannot be undone by a late answer', async () => {
    const { t, id } = await inside();
    await t.leave(t.aman, id);
    expect(await t.answer(t.priya, id, 'accept')).toMatchObject({ code: 'VISIT_GONE' });
    expect((await t.visit())?.state).toBe('leaving');
  });
});

describe('a visit belongs to one couple', () => {
  const everything = (id: string) =>
    [
      ['knock', {}],
      ['respond', { visitId: id, answer: 'accept' }],
      ['cancelKnock', { visitId: id }],
      ['leaveVisit', { visitId: id }],
    ] as const;

  it('needs a login and a connected partner', async () => {
    const { t, id } = await atTheDoor();
    const lone = (await t.create('Lone')).id;
    for (const [what, over] of everything(id)) {
      expect(await t.gateway[what](t.socket(), t.body(over))).toEqual({
        ok: false,
        code: 'NOT_SIGNED_IN',
      });
      expect(await t.gateway[what](t.socket(lone), t.body(over))).toEqual({
        ok: false,
        code: 'NOT_CONNECTED',
      });
    }
  });

  it('is nothing for anyone else', async () => {
    const { t, id } = await inside();
    const ravi = await t.create('Ravi');
    const theirs = await t.pair(ravi, await t.create('Meera'));
    for (const [what, over] of everything(id)) {
      expect(await t.gateway[what](t.socket(ravi.id), t.body(over))).toEqual({
        ok: false,
        code: 'WRONG_COUPLE',
      });
      if (what === 'knock') continue;
      expect(
        await t.gateway[what](t.socket(ravi.id), t.body({ ...over, coupleId: theirs.id })),
      ).toMatchObject({ code: 'VISIT_GONE', state: { coupleId: theirs.id, visit: null } });
    }
    expect((await t.visit())?.state).toBe('entering');
    expect(t.sent).toEqual([]);
  });

  it('is gone with the couple, and so is the minute of waiting', async () => {
    const { t, id } = await atTheDoor();
    await t.answer(t.priya, id, 'decline');
    await t.couples.unpair(auth(t.priya));
    const again = await t.pair({ id: t.aman }, { id: t.priya });
    expect(await t.session()).toMatchObject({ visit: null, knockAgainAt: {} });
    expect(await t.knock(t.aman)).toEqual({ ok: false, code: 'WRONG_COUPLE' });
    expect(await t.gateway.knock(t.socket(t.aman), t.body({ coupleId: again.id }))).toMatchObject({
      ok: true,
    });
  });

  it('tells nobody, and leaves nothing behind, when they unpair at that very moment', async () => {
    const { t, id } = await atTheDoor();
    const real = t.sessions.changeVisit.bind(t.sessions);
    jest.spyOn(t.sessions, 'changeVisit').mockImplementationOnce(async (input) => {
      const result = await real(input);
      await t.couples.unpair(auth(t.priya));
      return result;
    });
    expect(await t.answer(t.priya, id, 'accept')).toEqual({ ok: false, code: 'NOT_CONNECTED' });
    expect(t.sent).toEqual([]);
    expect((await t.sessions.ensure(t.couple.id)).visit).toBeUndefined();
  });

  it('leaves feelings and roses as they were', async () => {
    const { t, id } = await atTheDoor();
    await t.gateway.setFeeling(t.socket(t.aman), t.body({ feeling: 'loved' }));
    await t.gateway.sendFlower(t.socket(t.priya), t.body());
    await t.answer(t.priya, id, 'accept');
    const { flowers, me, visit } = await t.session();
    expect(me.feeling?.feeling).toBe('loved');
    expect(flowers).toHaveProperty(t.aman);
    expect(visit?.state).toBe('entering');
  });
});

describe('what a phone may ask for', () => {
  const good = () => ({ clientActionId: action(), coupleId: 'c1', visitId: action() });

  it.each([
    ['nothing', undefined],
    ['a text', 'visit'],
    ['no couple', { coupleId: undefined }],
    ['a short action id', { clientActionId: 'x' }],
    ['no visit', { visitId: undefined }],
    ['a visit that is a query', { visitId: { $ne: null } }],
    ['a visit with a path in its name', { visitId: 'visit.someone.else' }],
  ])('refuses %s', (_name, over) => {
    const base = good();
    const value = typeof over === 'object' ? { ...base, ...over } : over;
    expect(parseVisitAction(base)).toEqual(base);
    expect(parseVisitAction(value)).toBeUndefined();
    const asked = typeof value === 'object' ? { ...value, answer: 'accept' } : value;
    expect(parseVisitAnswer(asked)).toBeUndefined();
  });

  it.each([[undefined], ['yes'], [true], [{ $ne: null }]])('refuses the answer %p', (answer) => {
    expect(parseVisitAnswer({ ...good(), answer })).toBeUndefined();
  });

  it('understands both answers', () => {
    const base = good();
    expect(parseVisitAnswer({ ...base, answer: 'accept' })).toEqual({ ...base, accept: true });
    expect(parseVisitAnswer({ ...base, answer: 'decline' })).toEqual({ ...base, accept: false });
  });

  it('asks to try again when the database fails', async () => {
    const t = await build();
    jest.spyOn(t.sessions, 'changeVisit').mockRejectedValueOnce(new Error('db down'));
    expect(await t.knock(t.aman)).toEqual({ ok: false, code: 'TRY_AGAIN' });
    expect(t.sent).toEqual([]);
  });
});

describe('in MongoDB', () => {
  const chain = (value: unknown) => ({ lean: () => ({ exec: async () => value }) });
  const visit = { id: action(), guest: 'a', host: 'b', knockedAt: START };
  const step = () => ({ to: { visit, knockAgainAt: {} } });
  const change = () => ({ coupleId: 'c1', clientActionId: action(), step });

  it('only changes what it has just looked at, and looks again when that changed', async () => {
    const findOne = jest
      .fn()
      .mockReturnValueOnce(chain({ coupleId: 'c1', version: 4 }))
      .mockReturnValueOnce(chain({ coupleId: 'c1', version: 5 }));
    const findOneAndUpdate = jest
      .fn()
      .mockReturnValueOnce(chain(null))
      .mockReturnValueOnce(chain({ coupleId: 'c1', version: 6, visit }));
    const repository = new MongoTalkSessionsRepository({ findOne, findOneAndUpdate } as never);
    const input = change();
    const result = await repository.changeVisit(input);
    expect(result).toMatchObject({ done: true, session: { version: 6, visit } });
    expect(findOneAndUpdate.mock.calls.map(([filter]) => filter)).toEqual([
      { coupleId: 'c1', version: 4 },
      { coupleId: 'c1', version: 5 },
    ]);
    expect(findOneAndUpdate.mock.calls[1][1]).toMatchObject({
      $set: { visit, knockAgainAt: {} },
      $inc: { version: 1 },
      $push: { recentActions: { $each: [input.clientActionId] } },
    });
  });

  it('changes nothing for an action it has seen, a refusal or no session', async () => {
    const findOneAndUpdate = jest.fn();
    const input = change();
    const of = (now: unknown) =>
      new MongoTalkSessionsRepository({
        findOne: () => chain(now),
        findOneAndUpdate,
      } as never);
    const seen = { coupleId: 'c1', version: 4, recentActions: [input.clientActionId] };
    expect(await of(seen).changeVisit(input)).toMatchObject({ done: true });
    const plain = { coupleId: 'c1', version: 4 };
    expect(
      await of(plain).changeVisit({ ...input, step: () => ({ refused: 'VISIT_BUSY' }) }),
    ).toMatchObject({ done: false, refused: 'VISIT_BUSY' });
    expect(await of(plain).changeVisit({ ...input, step: () => ({ done: true }) })).toMatchObject({
      done: true,
    });
    expect(await of(null).changeVisit(input)).toBeUndefined();
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('gives up in the end instead of trying for ever', async () => {
    const repository = new MongoTalkSessionsRepository({
      findOne: () => chain({ coupleId: 'c1', version: 4 }),
      findOneAndUpdate: () => chain(null),
    } as never);
    await expect(repository.changeVisit(change())).rejects.toThrow();
  });
});
