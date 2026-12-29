import { ForbiddenException } from '@nestjs/common';

import { InMemoryCouplesRepository } from '../couples/couples.repository';
import { CouplesService } from '../couples/couples.service';
import { InMemoryAppNotificationsRepository } from '../notifications/app-notification.repository';
import { InMemoryNotificationDeviceRepository } from '../notifications/notification-device.repository';
import { NotificationsService } from '../notifications/notifications.service';
import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { TalkController } from './talk.controller';
import { TalkGateway } from './talk.gateway';
import { TalkPresenceService } from './talk-presence.service';
import { InMemoryTalkSessionsRepository } from './talk-sessions.repository';
import { CALL_AGAIN_MS, TalkService } from './talk.service';

const auth = (id: string) => ({ id, email: `${id}@example.test` });
const START = Date.parse('2026-12-29T10:00:00Z');

async function build() {
  const users = new UsersService(new InMemoryUsersRepository());
  const couples = new CouplesService(users, new InMemoryCouplesRepository());
  const presence = new TalkPresenceService(couples, users);
  const notifications = new NotificationsService(
    new InMemoryNotificationDeviceRepository(),
    new InMemoryAppNotificationsRepository(),
    users,
  );
  const push = jest.spyOn(notifications, 'sendAlertPush').mockResolvedValue(true);
  const talk = new TalkService(
    couples,
    users,
    new InMemoryTalkSessionsRepository(),
    presence,
    notifications,
  );
  const gateway = new TalkGateway(couples, presence, talk);
  const sent: { to: string; event: string; payload: unknown }[] = [];
  const sockets = new Map<string, { data: { activeTalkCoupleId?: string } }[]>();
  gateway.afterInit({
    in: (room: string) => ({ fetchSockets: async () => sockets.get(room) ?? [] }),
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
  const alone = await create('Alone');
  const couple = await couples.connect(
    auth(priya.id),
    (await couples.generatePairingCode(auth(aman.id))).pairingCode,
  );
  const controller = new TalkController(talk, gateway);
  return { aman, priya, alone, couple, controller, push, sent, sockets };
}

describe('calling the partner to Talk', () => {
  beforeEach(() => jest.useFakeTimers({ now: START, doNotFake: ['setImmediate', 'nextTick'] }));
  afterEach(() => jest.useRealTimers());

  it('tells their open app and their phone, and leads to Talk', async () => {
    const t = await build();
    t.sockets.set(`user:${t.priya.id}`, [{ data: {} }]);
    await expect(t.controller.call(auth(t.aman.id))).resolves.toEqual({
      success: true,
      data: { called: true },
    });
    const expiresAt = new Date(START + 5 * 60_000);
    expect(t.sent).toEqual([
      {
        to: `user:${t.priya.id}`,
        event: 'talk:called',
        payload: {
          coupleId: t.couple.id,
          fromUserId: t.aman.id,
          expiresAt: expiresAt.toISOString(),
        },
      },
    ]);
    expect(t.push.mock.calls).toEqual([
      [
        t.priya.id,
        'talk-call',
        expect.objectContaining({ route: '/talk', tag: `call:${t.couple.id}`, expiresAt }),
      ],
    ]);
  });

  it('is one call however often it is pressed, until some time has passed', async () => {
    const t = await build();
    await Promise.all([t.controller.call(auth(t.aman.id)), t.controller.call(auth(t.aman.id))]);
    await t.controller.call(auth(t.aman.id));
    expect([t.sent.length, t.push.mock.calls.length]).toEqual([1, 1]);
    // The other one may call back at once.
    await t.controller.call(auth(t.priya.id));
    expect(t.sent[1]).toMatchObject({ to: `user:${t.aman.id}` });
    jest.setSystemTime(START + CALL_AGAIN_MS);
    await t.controller.call(auth(t.aman.id));
    expect(t.sent).toHaveLength(3);
  });

  it('leaves someone alone who is in Talk already', async () => {
    const t = await build();
    t.sockets.set(`user:${t.priya.id}`, [{ data: { activeTalkCoupleId: t.couple.id } }]);
    await expect(t.controller.call(auth(t.aman.id))).resolves.toMatchObject({ success: true });
    expect([t.sent, t.push.mock.calls]).toEqual([[], []]);
    // That was no call: one can follow as soon as they leave.
    t.sockets.set(`user:${t.priya.id}`, [{ data: {} }]);
    await t.controller.call(auth(t.aman.id));
    expect(t.sent).toHaveLength(1);
  });

  it('needs a partner', async () => {
    const t = await build();
    await expect(t.controller.call(auth(t.alone.id))).rejects.toThrow(ForbiddenException);
    expect(t.sent).toEqual([]);
  });
});
