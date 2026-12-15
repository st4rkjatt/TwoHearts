import { InMemoryCouplesRepository } from '../couples/couples.repository';
import { CouplesService } from '../couples/couples.service';
import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { parsePlayMoment } from './talk-moments';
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
