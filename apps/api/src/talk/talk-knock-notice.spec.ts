import { InMemoryCouplesRepository } from '../couples/couples.repository';
import { CouplesService } from '../couples/couples.service';
import { InMemoryAppNotificationsRepository } from '../notifications/app-notification.repository';
import { InMemoryNotificationDeviceRepository } from '../notifications/notification-device.repository';
import { NotificationsService } from '../notifications/notifications.service';
import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { TalkGateway } from './talk.gateway';
import { TalkPresenceService } from './talk-presence.service';
import { InMemoryTalkSessionsRepository } from './talk-sessions.repository';
import { TalkService } from './talk.service';

const auth = (id: string) => ({ id, email: `${id}@example.test` });
let actions = 0;
const action = () => `action-${String((actions += 1)).padStart(12, '0')}`;
const settle = () => new Promise((done) => setTimeout(done, 10));

async function build() {
  const users = new UsersService(new InMemoryUsersRepository());
  const couples = new CouplesService(users, new InMemoryCouplesRepository());
  const sessions = new InMemoryTalkSessionsRepository();
  const presence = new TalkPresenceService(couples, users);
  const inbox = new InMemoryAppNotificationsRepository();
  const notifications = new NotificationsService(
    new InMemoryNotificationDeviceRepository(),
    inbox,
    users,
  );
  const push = jest.spyOn(notifications, 'sendMoodCard').mockResolvedValue(true);
  const talk = new TalkService(couples, users, sessions, presence, notifications);
  talk.onModuleInit();
  const gateway = new TalkGateway(couples, presence, talk);
  const sent: { to: string; event: string; payload: Record<string, unknown> }[] = [];
  const sockets = new Map<string, { data: { activeTalkCoupleId?: string } }[]>();
  gateway.afterInit({
    in: (room: string) => ({ fetchSockets: async () => sockets.get(room) ?? [] }),
    to: (to: string) => ({
      emit: (event: string, payload: Record<string, unknown>) => sent.push({ to, event, payload }),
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
  const socket = (userId: string) => ({ data: { userId } }) as never;
  const knock = async (id = action(), who = aman.id) => {
    const reply = await gateway.knock(socket(who), { clientActionId: id, coupleId: couple.id });
    await settle();
    return reply;
  };
  const answer = async (visitId: string, how: 'accept' | 'decline') => {
    const reply = await gateway.respond(socket(priya.id), {
      clientActionId: action(),
      coupleId: couple.id,
      visitId,
      answer: how,
    });
    await settle();
    return reply;
  };
  const cancel = async (visitId: string) => {
    const reply = await gateway.cancelKnock(socket(aman.id), {
      clientActionId: action(),
      coupleId: couple.id,
      visitId,
    });
    await settle();
    return reply;
  };
  const isHere = (activeTalkCoupleId?: string) =>
    sockets.set(`user:${priya.id}`, [{ data: { activeTalkCoupleId } }]);
  const list = async () => (await inbox.listForUser(priya.id, 10, 'all')).notifications;
  return { aman, priya, couple, notifications, push, knock, answer, cancel, isHere, list, sent };
}

describe('telling about a knock (T5.7)', () => {
  it('tells someone who is away, once, and leads to Talk', async () => {
    const t = await build();
    const id = action();
    expect(await t.knock(id)).toMatchObject({ ok: true });
    expect(await t.list()).toMatchObject([
      {
        title: 'Aman knocked while you were away',
        targetRoute: '/home',
        targetParams: { interaction: 'knock' },
        entityId: id,
      },
    ]);
    expect(t.push).toHaveBeenCalledTimes(1);
    expect(t.push.mock.calls[0]).toMatchObject([t.priya.id, { eventId: id, actionType: 'knock' }]);
    // The same knock again tells nobody again.
    expect(await t.knock(id)).toMatchObject({ ok: true });
    expect(await t.list()).toHaveLength(1);
    expect(t.push).toHaveBeenCalledTimes(1);
  });

  it('tells someone who is in the app but not in Talk, on their open screens too', async () => {
    const t = await build();
    t.isHere();
    await t.knock();
    expect(await t.list()).toHaveLength(1);
    const told = t.sent.filter(({ event }) => event === 'notification:created');
    expect(told).toMatchObject([{ to: `user:${t.priya.id}`, payload: { unreadCount: 1 } }]);
  });

  it('says nothing extra to someone in Talk: the knock at the door is enough', async () => {
    const t = await build();
    t.isHere(t.couple.id);
    await t.knock();
    expect(await t.list()).toEqual([]);
    expect(t.push).not.toHaveBeenCalled();
  });

  it('says nothing about a knock that cannot be made', async () => {
    const t = await build();
    await t.knock();
    expect(await t.knock()).toMatchObject({ ok: false, code: 'VISIT_BUSY' });
    expect(t.push).toHaveBeenCalledTimes(1);
  });

  it('says nothing about a knock answered before it came again', async () => {
    const t = await build();
    t.isHere(t.couple.id);
    const id = action();
    await t.knock(id);
    await t.answer(id, 'decline');
    t.isHere();
    expect(await t.knock(id)).toMatchObject({ ok: true });
    expect(t.push).not.toHaveBeenCalled();
    expect(await t.list()).toEqual([]);
  });

  it('never tells the one who knocked', async () => {
    const t = await build();
    await t.knock();
    expect(t.push.mock.calls.every(([to]) => to === t.priya.id)).toBe(true);
    const toAman = t.sent.filter(({ to }) => to === `user:${t.aman.id}`);
    expect(toAman.filter(({ event }) => event.startsWith('notification:'))).toEqual([]);
  });

  it.each(['accept', 'decline'] as const)('is read once the knock is answered: %s', async (how) => {
    const t = await build();
    const id = action();
    await t.knock(id);
    await t.answer(id, how);
    expect((await t.list())[0]?.readAt).toBeDefined();
    expect(t.sent.filter(({ event }) => event === 'notification:read')).toMatchObject([
      { to: `user:${t.priya.id}`, payload: { entityId: id, unreadCount: 0 } },
    ]);
  });

  it('stays to be read when the knock was given up: they did come by', async () => {
    const t = await build();
    const id = action();
    await t.knock(id);
    await t.cancel(id);
    expect((await t.list())[0]?.readAt).toBeUndefined();
  });

  it('leaves the knock at the door when nobody could be told', async () => {
    const t = await build();
    jest.spyOn(t.notifications, 'notifyKnock').mockRejectedValue(new Error('db down'));
    t.push.mockRejectedValue(new Error('no push'));
    expect(await t.knock()).toMatchObject({ ok: true });
    expect(await t.knock()).toMatchObject({ code: 'VISIT_BUSY' });
  });

  it('does not wait for the push', async () => {
    const t = await build();
    t.push.mockReturnValue(new Promise(() => undefined));
    expect(await t.knock()).toMatchObject({ ok: true });
    expect(t.sent.some(({ event }) => event === 'notification:created')).toBe(true);
  });
});
