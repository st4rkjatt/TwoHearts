import { InMemoryCouplesRepository } from '../couples/couples.repository';
import { CouplesService } from '../couples/couples.service';
import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { ASK_MS, ASK_SHOWN_MS, END_TOGETHER, PAIRED_MOMENTS, parsePlayMoment } from './talk-moments';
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
  const ask = (userId: string, what: unknown, over: object = {}) =>
    gateway.askMoment({ data: { userId } } as never, {
      clientActionId: action(),
      coupleId: couple.id,
      action: what,
      ...over,
    });
  const answer = (userId: string, askId: string, reply: string, over: object = {}) =>
    gateway.answerMoment({ data: { userId } } as never, {
      clientActionId: action(),
      coupleId: couple.id,
      askId,
      reply,
      ...over,
    });
  /** Asked by one and accepted by the other: plays on both phones. */
  const together = async (from: string, to: string, what: string, visitId: string) => {
    const askId = action();
    const asked = await ask(from, what, { clientActionId: askId, visitId });
    if (!asked.ok) return asked;
    return answer(to, askId, 'accept', { visitId });
  };
  /** Aman knocks, Priya lets him in, and he has walked in. */
  const visit = async () => {
    const visitId = action();
    await talk.knock(aman.id, { coupleId: couple.id, clientActionId: visitId });
    await talk.respond(priya.id, { coupleId: couple.id, clientActionId: action(), visitId, accept: true });
    jest.advanceTimersByTime(ENTER_MS);
    return visitId;
  };
  return { talk, aman, priya, couple, play, ask, answer, together, visit, sent };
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
    expect(await t.ask(t.priya.id, what)).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
    expect(await t.ask(t.priya.id, what, request)).toMatchObject({ ok: false, code: 'VISIT_GONE' });
    await t.talk.knock(t.aman.id, { coupleId, clientActionId: visitId });
    await t.talk.respond(t.priya.id, { coupleId, clientActionId: action(), visitId, accept: true });
    jest.advanceTimersByTime(ENTER_MS - 1);
    expect(await t.ask(t.priya.id, what, request)).toMatchObject({ ok: false, code: 'VISIT_GONE' });
    jest.advanceTimersByTime(1);
    expect(await t.ask(t.priya.id, what, { visitId: action() })).toMatchObject({ ok: false, code: 'VISIT_GONE' });
    // Never straight away: it is asked for, and plays once the other says yes.
    expect(await t.play(t.priya.id, what, request)).toMatchObject({ ok: false, code: 'ASK_FIRST' });
    expect(await t.ask(t.priya.id, what, request)).toMatchObject({ ok: true });
    expect(t.sent[0]!.payload.moments).toBeUndefined();
    expect(t.sent[0]!.payload.ask).toMatchObject({ id: request.clientActionId, from: t.priya.id, action: what, state: 'asking' });
    t.sent.length = 0;
    const yes = { clientActionId: action(), visitId };
    const played = await t.answer(t.aman.id, request.clientActionId, 'accept', yes);
    expect(played).toMatchObject({ ok: true });
    expect(t.sent).toHaveLength(2);
    expect(t.sent[0]!.payload.moments?.[t.priya.id]).toMatchObject({ action: what, id: request.clientActionId });
    expect(t.sent[0]!.payload.ask).toMatchObject({ state: 'accepted' });
    expect(t.sent[1]!.payload).toEqual(t.sent[0]!.payload);
    expect(await t.answer(t.aman.id, request.clientActionId, 'accept', yes)).toEqual(played);
    expect(await t.ask(t.aman.id, 'hug', { visitId })).toMatchObject({ ok: false, code: 'VISIT_BUSY' });
    expect(await t.play(t.aman.id, 'dance')).toMatchObject({ ok: false, code: 'VISIT_BUSY' });
    await t.talk.leaveVisit(t.priya.id, { coupleId, clientActionId: action(), visitId });
    const after = await t.talk.getSession(auth(t.aman.id));
    expect(after.moments).toBeUndefined();
    expect(after.ask).toBeUndefined();
    expect(await t.ask(t.priya.id, what, { visitId })).toMatchObject({ ok: false, code: 'VISIT_GONE' });
  });

  it('has every Together moment of the stage, all inside a visit', () => {
    for (const id of ['shoulder_rest', 'forehead_touch', 'cheek_kiss', 'cuddle', 'eye_contact', 'head_pat',
      'hair_ruffle', 'tickle', 'shoulder_massage', 'emotional_comfort', 'head_massage', 'couple_dance', 'shared_laugh', 'emotional_hug',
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
    expect(await t.together(t.priya.id, t.aman.id, 'cuddle', visitId)).toMatchObject({ ok: true });
    jest.advanceTimersByTime(6000);
    expect(await t.ask(t.aman.id, 'hug', { visitId })).toMatchObject({ ok: false, code: 'VISIT_BUSY' });
    expect(await t.play(t.aman.id, END_TOGETHER, { visitId: action() })).toMatchObject({ ok: false, code: 'VISIT_GONE' });
    expect(await t.play(t.aman.id, END_TOGETHER, { visitId })).toMatchObject({ ok: true });
    // A phone that looks now sees it ended, not the cuddle to play again.
    const moments = (await t.talk.getSession(auth(t.priya.id))).moments;
    expect(moments?.[t.aman.id]).toMatchObject({ action: END_TOGETHER });
    expect(moments?.[t.priya.id]).toBeUndefined();
    // They are still letting go / getting up for the end's seconds.
    expect(await t.ask(t.aman.id, 'hug', { visitId })).toMatchObject({ ok: false, code: 'VISIT_BUSY' });
    jest.advanceTimersByTime(STAGE_ACTION_SECONDS[END_TOGETHER] * 1000);
    expect(await t.together(t.aman.id, t.priya.id, 'hug', visitId)).toMatchObject({ ok: true });
  });

  describe('a hug they hold', () => {
    const minutes = (n: number) => n * 60_000;

    it.each(['aman', 'priya'] as const)('goes on for both until %s ends it', async (who) => {
      const t = await build();
      const visitId = await t.visit();
      expect(await t.together(t.priya.id, t.aman.id, 'hug', visitId)).toMatchObject({ ok: true });
      jest.advanceTimersByTime(minutes(5));
      // A phone that looks (or comes back) now gets it with when it began, so both are in the same hold.
      const seen = await Promise.all([t.aman, t.priya].map(async (p) => (await t.talk.getSession(auth(p.id))).moments));
      expect(seen[0]?.[t.priya.id]).toMatchObject({ action: 'hug' });
      expect(seen[1]).toEqual(seen[0]);
      expect(await t.play(t[who].id, END_TOGETHER, { visitId })).toMatchObject({ ok: true });
      const after = (await t.talk.getSession(auth(t.aman.id))).moments;
      expect(Object.values(after ?? {}).map((m) => m.action)).toEqual([END_TOGETHER]);
      // Letting go, then the next; and a wave does not bring the old hug back.
      jest.advanceTimersByTime(STAGE_ACTION_SECONDS[END_TOGETHER] * 1000);
      expect(await t.play(t[who].id, 'wave')).toMatchObject({ ok: true });
      const waving = (await t.talk.getSession(auth(t.aman.id))).moments;
      expect(Object.values(waving ?? {}).map((m) => m.action)).toEqual(['wave']);
      expect(await t.together(t.aman.id, t.priya.id, 'handshake', visitId)).toMatchObject({ ok: true });
    });

    it('makes way for the next they agree to once they have hugged (an older app cannot end it)', async () => {
      const t = await build();
      const visitId = await t.visit();
      await t.together(t.priya.id, t.aman.id, 'hug', visitId);
      jest.advanceTimersByTime(3000);
      expect(await t.ask(t.aman.id, 'handshake', { visitId })).toMatchObject({ ok: false, code: 'VISIT_BUSY' });
      jest.advanceTimersByTime(30_000);
      // A wave of one of them leaves the hug on.
      expect(await t.play(t.aman.id, 'wave')).toMatchObject({ ok: true });
      expect((await t.talk.getSession(auth(t.aman.id))).moments?.[t.priya.id]).toMatchObject({ action: 'hug' });
      expect(await t.together(t.aman.id, t.priya.id, 'handshake', visitId)).toMatchObject({ ok: true });
      const { moments } = await t.talk.getSession(auth(t.priya.id));
      expect(Object.values(moments ?? {}).map((m) => m.action)).toEqual(['handshake']);
    });

    it('is over with its visit, and does not come back in the next one', async () => {
      const t = await build();
      const visitId = await t.visit();
      await t.together(t.priya.id, t.aman.id, 'hug', visitId);
      jest.advanceTimersByTime(minutes(1));
      await t.talk.leaveVisit(t.priya.id, { coupleId: t.couple.id, clientActionId: action(), visitId });
      expect((await t.talk.getSession(auth(t.aman.id))).moments).toBeUndefined();
      jest.advanceTimersByTime(minutes(2));
      const next = await t.visit();
      expect((await t.talk.getSession(auth(t.aman.id))).moments).toBeUndefined();
      expect(await t.together(t.aman.id, t.priya.id, 'hug', next)).toMatchObject({ ok: true });
    });
  });

  it('plays nothing on a no; the asker may ask again', async () => {
    const t = await build();
    const visitId = await t.visit();
    const askId = action();
    await t.ask(t.aman.id, 'couple_dance', { clientActionId: askId, visitId });
    // The asker cannot say yes for the other, nor the other take it back.
    expect(await t.answer(t.aman.id, askId, 'accept', { visitId })).toMatchObject({ ok: false, code: 'VISIT_GONE' });
    expect(await t.answer(t.priya.id, askId, 'cancel', { visitId })).toMatchObject({ ok: false, code: 'VISIT_GONE' });
    // Only one thing asked at a time.
    expect(await t.ask(t.priya.id, 'hug', { visitId })).toMatchObject({ ok: false, code: 'VISIT_BUSY' });
    expect(await t.answer(t.priya.id, askId, 'decline', { visitId })).toMatchObject({ ok: true });
    const seen = await t.talk.getSession(auth(t.aman.id));
    expect(seen.moments).toBeUndefined();
    expect(seen.ask).toMatchObject({ id: askId, state: 'declined' });
    // Too late to change one's mind; a new ask is fine.
    expect(await t.answer(t.priya.id, askId, 'accept', { visitId })).toMatchObject({ ok: false, code: 'VISIT_GONE' });
    // Dancing alone needs nobody's yes, and the partner watches it.
    expect(await t.play(t.aman.id, 'dance')).toMatchObject({ ok: true });
    expect(await t.together(t.aman.id, t.priya.id, 'couple_dance', visitId)).toMatchObject({ ok: true });
  });

  it('lets the asker take it back', async () => {
    const t = await build();
    const visitId = await t.visit();
    const askId = action();
    await t.ask(t.priya.id, 'pillow_fight', { clientActionId: askId, visitId });
    expect(await t.answer(t.priya.id, askId, 'cancel', { visitId })).toMatchObject({ ok: true });
    expect((await t.talk.getSession(auth(t.aman.id))).ask).toMatchObject({ state: 'cancelled' });
    expect(await t.answer(t.aman.id, askId, 'accept', { visitId })).toMatchObject({ ok: false, code: 'VISIT_GONE' });
  });

  it('runs out unanswered, and is then let go', async () => {
    const t = await build();
    const visitId = await t.visit();
    const askId = action();
    await t.ask(t.aman.id, 'hug', { clientActionId: askId, visitId });
    jest.advanceTimersByTime(ASK_MS - 1);
    expect((await t.talk.getSession(auth(t.priya.id))).ask).toMatchObject({ state: 'asking' });
    jest.advanceTimersByTime(1);
    expect((await t.talk.getSession(auth(t.priya.id))).ask).toMatchObject({ state: 'expired' });
    expect(await t.answer(t.priya.id, askId, 'accept', { visitId })).toMatchObject({ ok: false, code: 'VISIT_EXPIRED' });
    // Asking again is fine at once.
    expect(await t.together(t.aman.id, t.priya.id, 'hug', visitId)).toMatchObject({ ok: true });
    jest.advanceTimersByTime(ASK_SHOWN_MS + 1);
    expect((await t.talk.getSession(auth(t.priya.id))).ask).toBeUndefined();
  });

  it('asks only for Together moments, inside a visit', async () => {
    const t = await build();
    const visitId = await t.visit();
    expect(await t.ask(t.aman.id, 'dance', { visitId })).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
    expect(await t.ask(t.aman.id, END_TOGETHER, { visitId })).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
    expect(await t.ask(t.aman.id, 'hug')).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
    expect(await t.ask(t.aman.id, 'hug', { visitId: action() })).toMatchObject({ ok: false, code: 'VISIT_GONE' });
    expect(await t.answer(t.priya.id, 'x', 'accept', { visitId })).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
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
