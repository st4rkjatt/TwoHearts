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
  const send = async (id = action()) => {
    const reply = await gateway.sendFlower(socket(aman.id), {
      clientActionId: id,
      coupleId: couple.id,
    });
    await settle();
    return reply;
  };
  const pickUp = async (flowerId: string) => {
    const reply = await gateway.pickUpFlower(socket(priya.id), {
      clientActionId: action(),
      coupleId: couple.id,
      flowerId,
    });
    await settle();
    return reply;
  };
  const isHere = (activeTalkCoupleId?: string) =>
    sockets.set(`user:${priya.id}`, [{ data: { activeTalkCoupleId } }]);
  const list = async () => (await inbox.listForUser(priya.id, 10, 'all')).notifications;
  return { aman, priya, couple, couples, notifications, push, send, pickUp, isHere, list, sent };
}

describe('telling about a rose', () => {
  it('tells someone who is away, once, and leads to Talk', async () => {
    const t = await build();
    const id = action();
    await t.send(id);
    expect(await t.list()).toMatchObject([
      {
        title: 'Aman sent you a rose',
        targetRoute: '/home',
        targetParams: { interaction: 'rose' },
        entityId: id,
      },
    ]);
    expect(t.push).toHaveBeenCalledTimes(1);
    expect(t.push.mock.calls[0]).toMatchObject([t.priya.id, { eventId: id, actionType: 'rose' }]);

    expect(await t.send(id)).toMatchObject({ ok: true });
    expect(await t.list()).toHaveLength(1);
    expect(t.push).toHaveBeenCalledTimes(1);
  });

  it('tells someone who is in the app but not in Talk', async () => {
    const t = await build();
    t.isHere();
    await t.send();
    expect(await t.list()).toHaveLength(1);
    const told = t.sent.filter(({ event }) => event === 'notification:created');
    expect(told).toMatchObject([{ to: `user:${t.priya.id}`, payload: { unreadCount: 1 } }]);
  });

  it('says nothing extra to someone who is in Talk', async () => {
    const t = await build();
    t.isHere(t.couple.id);
    await t.send();
    expect(await t.list()).toEqual([]);
    expect(t.push).not.toHaveBeenCalled();
  });

  it('says nothing for a second rose that cannot be sent', async () => {
    const t = await build();
    await t.send();
    expect(await t.send()).toMatchObject({ ok: false, code: 'FLOWER_WAITING' });
    expect(t.push).toHaveBeenCalledTimes(1);
  });

  it('says nothing about a rose picked up before the send came again', async () => {
    const t = await build();
    t.isHere(t.couple.id);
    const id = action();
    await t.send(id);
    await t.pickUp(id);
    t.isHere();
    expect(await t.send(id)).toMatchObject({ ok: true });
    expect(t.push).not.toHaveBeenCalled();
  });

  it('is read once the rose has been picked up', async () => {
    const t = await build();
    const id = action();
    await t.send(id);
    await t.pickUp(id);
    expect((await t.list())[0]?.readAt).toBeDefined();
    expect(t.sent.filter(({ event }) => event === 'notification:read')).toMatchObject([
      { to: `user:${t.priya.id}`, payload: { entityId: id, unreadCount: 0 } },
    ]);
  });

  it('leaves the rose where it is when nobody could be told', async () => {
    const t = await build();
    jest.spyOn(t.notifications, 'notifyRose').mockRejectedValue(new Error('db down'));
    t.push.mockRejectedValue(new Error('no push'));
    expect(await t.send()).toMatchObject({ ok: true });
    expect(await t.send()).toMatchObject({ code: 'FLOWER_WAITING' });
  });

  it('does not wait for the push', async () => {
    const t = await build();
    t.push.mockReturnValue(new Promise(() => undefined));
    expect(await t.send()).toMatchObject({ ok: true });
    expect(t.sent.some(({ event }) => event === 'notification:created')).toBe(true);
  });
});
