import { InMemoryCouplesRepository } from '../couples/couples.repository';
import { CouplesService } from '../couples/couples.service';
import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { parseSetPosture } from './talk-postures';
import { TalkPresenceService } from './talk-presence.service';
import { InMemoryTalkSessionsRepository } from './talk-sessions.repository';
import { PublicTalkState, TalkService } from './talk.service';
import { TalkGateway } from './talk.gateway';

const auth = (id: string) => ({ id, email: `${id}@example.test` });
let actions = 0;
const action = () => `posture-${String((actions += 1)).padStart(12, '0')}`;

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
  const take = (userId: string, posture: unknown, over: object = {}) =>
    gateway.setPosture({ data: { userId } } as never, {
      clientActionId: action(),
      coupleId: couple.id,
      posture,
      ...over,
    });
  return { talk, aman, priya, couple, take, sent };
}

describe('a posture in Talk', () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-16T10:00:00.000Z') }));
  afterEach(() => jest.useRealTimers());

  it('reaches both phones, and sitting again takes it away', async () => {
    const t = await build();
    expect(await t.take(t.priya.id, 'lie')).toEqual(expect.objectContaining({ ok: true, version: 2 }));
    expect(new Set(t.sent.map(({ to }) => to))).toEqual(
      new Set([`user:${t.priya.id}`, `user:${t.aman.id}`]),
    );
    expect(t.sent[0]?.payload.postures).toEqual({ [t.priya.id]: 'lie' });

    await t.take(t.aman.id, 'stand');
    const session = await t.talk.getSession(auth(t.aman.id));
    expect(session.postures).toEqual({ [t.priya.id]: 'lie', [t.aman.id]: 'stand' });

    await t.take(t.aman.id, 'chai');
    expect((await t.talk.getSession(auth(t.priya.id))).postures).toEqual({
      [t.priya.id]: 'lie',
      [t.aman.id]: 'chai',
    });

    await t.take(t.aman.id, 'work');
    expect((await t.talk.getSession(auth(t.priya.id))).postures).toEqual({
      [t.priya.id]: 'lie',
      [t.aman.id]: 'work',
    });

    await t.take(t.aman.id, 'cook');
    expect((await t.talk.getSession(auth(t.priya.id))).postures).toEqual({
      [t.priya.id]: 'lie',
      [t.aman.id]: 'cook',
    });

    await t.take(t.priya.id, 'sit');
    await t.take(t.aman.id, 'sit');
    const seated = await t.talk.getSession(auth(t.priya.id));
    expect(seated).not.toHaveProperty('postures');
  });

  it('counts a retried action once', async () => {
    const t = await build();
    const id = action();
    await t.take(t.priya.id, 'stand', { clientActionId: id });
    const again = await t.take(t.priya.id, 'stand', { clientActionId: id });
    expect(again).toEqual(expect.objectContaining({ ok: true, version: 2 }));
  });

  it('refuses anything that is not a posture, or another couple', async () => {
    const t = await build();
    expect(await t.take(t.priya.id, 'fly')).toEqual(expect.objectContaining({ ok: false }));
    expect(await t.take(t.priya.id, 'lie', { coupleId: 'someone-else' })).toEqual(
      expect.objectContaining({ ok: false }),
    );
    expect(parseSetPosture({ clientActionId: 'x', coupleId: 'c', posture: 'sit' })).toBeUndefined();
  });
});
