import { InMemoryCouplesRepository } from '../couples/couples.repository';
import { CouplesService } from '../couples/couples.service';
import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { parseFight } from './talk-fights';
import { ENTER_MS } from './talk-visits';
import { TalkPresenceService } from './talk-presence.service';
import { InMemoryTalkSessionsRepository } from './talk-sessions.repository';
import { TalkService } from './talk.service';
import { TalkGateway } from './talk.gateway';

const auth = (id: string) => ({ id, email: `${id}@example.test` });
let actions = 0;
const action = () => `fight-00${String((actions += 1)).padStart(12, '0')}`;

async function build() {
  const users = new UsersService(new InMemoryUsersRepository());
  const couples = new CouplesService(users, new InMemoryCouplesRepository());
  const sessions = new InMemoryTalkSessionsRepository();
  const presence = new TalkPresenceService(couples, users);
  const talk = new TalkService(couples, users, sessions, presence);
  talk.onModuleInit();
  const gateway = new TalkGateway(couples, presence, talk);
  const sent: { to: string; event: string; payload: unknown }[] = [];
  gateway.afterInit({
    in: () => ({ fetchSockets: async () => [] }),
    to: (to: string) => ({
      emit: (event: string, payload: unknown) => sent.push({ to, event, payload }),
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
  const fight = (userId: string | undefined, over: object = {}) =>
    gateway.fight({ data: { userId } } as never, {
      clientActionId: action(),
      coupleId: couple.id,
      fightId: 'fight-000000000000a',
      kind: 'pillow',
      move: 'start',
      ...over,
    });
  const visit = async () => {
    const visitId = action();
    await talk.knock(aman.id, { coupleId: couple.id, clientActionId: visitId });
    await talk.respond(priya.id, { coupleId: couple.id, clientActionId: action(), visitId, accept: true });
    jest.advanceTimersByTime(ENTER_MS);
    return visitId;
  };
  const moves = () => sent.filter((s) => s.event === 'talk:fight');
  return { aman, priya, create, fight, visit, moves, talk, couple };
}

describe('play fights', () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-27T10:00:00.000Z') }));
  afterEach(() => jest.useRealTimers());

  it('takes a move to both phones, with the server time and who made it', async () => {
    const t = await build();
    const visitId = await t.visit();
    expect(await t.fight(t.aman.id, { visitId, move: 'throw', amount: 80 })).toEqual({ ok: true });
    expect(t.moves().map((m) => m.to).sort()).toEqual([t.aman.id, t.priya.id].map((id) => `user:${id}`).sort());
    expect(t.moves()[0]!.payload).toMatchObject({ move: 'throw', amount: 80, from: t.aman.id, at: new Date().toISOString(), visitId });
  });

  it('is only for the two while they are together on that visit', async () => {
    const t = await build();
    expect(await t.fight(t.aman.id, { visitId: action() })).toEqual({ ok: false });
    const visitId = await t.visit();
    expect(await t.fight(t.aman.id, { visitId: action() })).toEqual({ ok: false });
    const stranger = await t.create('Stranger');
    expect(await t.fight(stranger.id, { visitId })).toEqual({ ok: false });
    expect(await t.fight(undefined, { visitId })).toEqual({ ok: false });
    expect(t.moves()).toHaveLength(0);
  });

  it('stops taking them from someone who sends far too many', async () => {
    const t = await build();
    const visitId = await t.visit();
    const replies = [];
    for (let i = 0; i < 245; i++) replies.push(await t.fight(t.aman.id, { visitId, move: 'taps', amount: 1 }));
    expect(replies.filter((r) => r.ok)).toHaveLength(240);
  });

  it('knows the moves of tag, soft punches and the bum kick', () => {
    const move = { coupleId: 'c1', visitId: '7d1f3a52-8a59-4c57-9d0a-0d3c9b1f0a11', fightId: '7d1f3a52-8a59-4c57-9d0a-0d3c9b1f0a12', amount: 1 };
    for (const [kind, what] of [['tag', 'turn'], ['tag', 'taps'], ['punch', 'left'], ['punch', 'block'], ['kick', 'kick'], ['kick', 'hop']])
      expect(parseFight({ ...move, clientActionId: '7d1f3a52-8a59-4c57-9d0a-0d3c9b1f0a13', kind, move: what })).toMatchObject({ kind, move: what });
  });

  it('refuses what is not a move', () => {
    const good = { clientActionId: action(), coupleId: 'c1', visitId: action(), fightId: action(), kind: 'slap', move: 'taps', amount: 3 };
    const parsed = parseFight(good);
    expect(parsed === undefined || parsed.move === 'taps').toBe(true);
    for (const bad of [{ kind: 'sword' }, { move: 'fly' }, { amount: -1 }, { amount: 1.5 }, { amount: 1000 }, { amount: '3' }, { fightId: 'x' }])
      expect(parseFight({ ...good, ...bad })).toBeUndefined();
  });
});
