import { InMemoryCouplesRepository } from '../couples/couples.repository';
import { CouplesService } from '../couples/couples.service';
import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { END_TOGETHER, PAIRED_MOMENTS, parsePlayMoment } from './talk-moments';
import { ENTER_MS } from './talk-visits';
import { STAGE_ACTION_SECONDS } from '../stage/stage-catalog.generated';
import { TalkPresenceService } from './talk-presence.service';
import { InMemoryTalkSessionsRepository } from './talk-sessions.repository';
import { PublicTalkState, TalkService } from './talk.service';
import { TalkGateway } from './talk.gateway';

const auth = (id: string) => ({ id, email: `${id}@example.test` });
let actions = 0;
const action = () => `moment-0${String((actions += 1)).padStart(12, '0')}`;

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
  const aman = await create('Aman');
  const priya = await create('Priya');
  const couple = await couples.connect(
    auth(priya.id),
    (await couples.generatePairingCode(auth(aman.id))).pairingCode,
  );
  const play = (userId: string, what: unknown, over: object = {}) =>
    gateway.playMoment({ data: { userId } } as never, {
      clientActionId: action(),
      coupleId: couple.id,
      action: what,
      ...over,
    });
  return { talk, aman, priya, couple, play, sent };
}

describe('a moment in Talk', () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-16T10:00:00.000Z') }));
  afterEach(() => jest.useRealTimers());

  it.each(Object.keys(STAGE_ACTION_SECONDS).filter((id) => !(PAIRED_MOMENTS as readonly string[]).includes(id)))(
    'sends %s once to both people outside a visit', async (what) => {
      const t = await build();
      expect(await t.play(t.priya.id, what)).toMatchObject({ ok: true });
      expect(t.sent).toHaveLength(2);
      expect(t.sent[0]!.payload.moments?.[t.priya.id]).toMatchObject({ action: what });
      expect(t.sent[1]!.payload).toEqual(t.sent[0]!.payload);
    },
  );

  it.each(PAIRED_MOMENTS.filter((id) => id !== END_TOGETHER))('keeps %s inside one joined visit, even on retry and leave', async (what) => {
    const t = await build();
    const coupleId = t.couple.id;
    const visitId = action();
    const request = { clientActionId: action(), visitId };
    expect(await t.play(t.priya.id, what)).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
    expect(await t.play(t.priya.id, what, request)).toMatchObject({ ok: false, code: 'VISIT_GONE' });
    await t.talk.knock(t.aman.id, { coupleId, clientActionId: visitId });
    await t.talk.respond(t.priya.id, { coupleId, clientActionId: action(), visitId, accept: true });
    jest.advanceTimersByTime(ENTER_MS - 1);
    expect(await t.play(t.priya.id, what, request)).toMatchObject({ ok: false, code: 'VISIT_GONE' });
    jest.advanceTimersByTime(1);
    expect(await t.play(t.priya.id, what, { visitId: action() })).toMatchObject({ ok: false, code: 'VISIT_GONE' });
    const played = await t.play(t.priya.id, what, request);
    expect(played).toMatchObject({ ok: true });
    expect(t.sent).toHaveLength(2);
    expect(t.sent[0]!.payload.moments?.[t.priya.id]).toMatchObject({ action: what, id: request.clientActionId });
    expect(t.sent[1]!.payload).toEqual(t.sent[0]!.payload);
    expect(await t.play(t.priya.id, what, request)).toEqual(played);
    expect(await t.play(t.aman.id, 'hug', { visitId })).toMatchObject({ ok: false, code: 'VISIT_BUSY' });
    expect(await t.play(t.aman.id, 'dance')).toMatchObject({ ok: false, code: 'VISIT_BUSY' });
    await t.talk.leaveVisit(t.priya.id, { coupleId, clientActionId: action(), visitId });
    expect((await t.talk.getSession(auth(t.aman.id))).moments).toBeUndefined();
    expect(await t.play(t.priya.id, what, { visitId })).toMatchObject({ ok: false, code: 'VISIT_GONE' });
  });

  it('has every Together moment of the stage, all inside a visit', () => {
    for (const id of ['shoulder_rest', 'forehead_touch', 'cheek_kiss', 'cuddle', 'eye_contact', 'head_pat',
      'shoulder_massage', 'emotional_comfort', 'head_massage', 'couple_dance', 'shared_laugh', 'emotional_hug',
      'reunion_hug', 'relax_together', 'hold_hands', 'hug', 'handshake', 'sit_together'])
      expect(PAIRED_MOMENTS).toContain(id);
  });

  it('ends a Together moment early on both phones; the next waits until they have let go', async () => {
    const t = await build();
    const coupleId = t.couple.id;
    const visitId = action();
    await t.talk.knock(t.aman.id, { coupleId, clientActionId: visitId });
    await t.talk.respond(t.priya.id, { coupleId, clientActionId: action(), visitId, accept: true });
    jest.advanceTimersByTime(ENTER_MS);
    // Nothing to end yet: fine, and nothing changes.
    expect(await t.play(t.aman.id, END_TOGETHER, { visitId })).toMatchObject({ ok: true });
    expect((await t.talk.getSession(auth(t.aman.id))).moments).toBeUndefined();
    expect(await t.play(t.priya.id, 'cuddle', { visitId })).toMatchObject({ ok: true });
    jest.advanceTimersByTime(6000);
    expect(await t.play(t.aman.id, 'hug', { visitId })).toMatchObject({ ok: false, code: 'VISIT_BUSY' });
    expect(await t.play(t.aman.id, END_TOGETHER, { visitId: action() })).toMatchObject({ ok: false, code: 'VISIT_GONE' });
    expect(await t.play(t.aman.id, END_TOGETHER, { visitId })).toMatchObject({ ok: true });
    // A phone that looks now sees it ended, not the cuddle to play again.
    const moments = (await t.talk.getSession(auth(t.priya.id))).moments;
    expect(moments?.[t.aman.id]).toMatchObject({ action: END_TOGETHER });
    expect(moments?.[t.priya.id]).toBeUndefined();
    // They are still letting go / getting up for the end's seconds.
    expect(await t.play(t.aman.id, 'hug', { visitId })).toMatchObject({ ok: false, code: 'VISIT_BUSY' });
    jest.advanceTimersByTime(STAGE_ACTION_SECONDS[END_TOGETHER] * 1000);
    expect(await t.play(t.aman.id, 'hug', { visitId })).toMatchObject({ ok: true });
  });

  it('reaches both phones with when it started', async () => {
    const t = await build();
    expect(await t.play(t.priya.id, 'wave')).toEqual(expect.objectContaining({ ok: true, version: 2 }));
    expect(new Set(t.sent.map(({ to }) => to))).toEqual(
      new Set([`user:${t.priya.id}`, `user:${t.aman.id}`]),
    );
    expect(t.sent[0]?.payload.moments?.[t.priya.id]).toEqual(
      expect.objectContaining({ action: 'wave', at: '2026-12-16T10:00:00.000Z' }),
    );
  });

  it('is over once it has played, so a phone that comes back later does not play it again', async () => {
    const t = await build();
    await t.play(t.aman.id, 'laugh');
    jest.setSystemTime(new Date('2026-12-16T10:00:03.000Z'));
    expect((await t.talk.getSession(auth(t.priya.id))).moments).toEqual({
      [t.aman.id]: expect.objectContaining({ action: 'laugh' }),
    });
    jest.setSystemTime(new Date('2026-12-16T10:00:10.000Z'));
    expect(await t.talk.getSession(auth(t.priya.id))).not.toHaveProperty('moments');
  });

  it('counts a retried moment once', async () => {
    const t = await build();
    const id = action();
    await t.play(t.priya.id, 'dance', { clientActionId: id });
    expect(await t.play(t.priya.id, 'dance', { clientActionId: id })).toEqual(
      expect.objectContaining({ ok: true, version: 2 }),
    );
  });

  it('takes only actions the stage has', async () => {
    const t = await build();
    expect(await t.play(t.priya.id, 'happy')).toEqual({ ok: false, code: 'BAD_REQUEST' });
    expect(await t.play(t.priya.id, 'toString')).toEqual({ ok: false, code: 'BAD_REQUEST' });
    expect(parsePlayMoment({ clientActionId: 'x', coupleId: 'c', action: 'wave' })).toBeUndefined();
  });
});
