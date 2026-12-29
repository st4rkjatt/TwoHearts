import { InMemoryAppNotificationsRepository } from './app-notification.repository';
import { InMemoryNotificationDeviceRepository } from './notification-device.repository';
import { NotificationsService } from './notifications.service';
import { isQuietNow } from './push-alerts';

type Push = { token: string; data: Record<string, string> };

/** A Google that never leaves this computer. */
function build(
  answer: (token: string) => { status: number; body?: unknown } = () => ({ status: 200 }),
) {
  const devices = new InMemoryNotificationDeviceRepository();
  const service = new NotificationsService(devices, new InMemoryAppNotificationsRepository());
  Object.assign(service, {
    getAccessToken: async () => 'synthetic-access',
    serviceAccount: async () => ({ project_id: 'synthetic' }),
  });
  const pushed: Push[] = [];
  jest.spyOn(global, 'fetch').mockImplementation(async (_url, init) => {
    const { message } = JSON.parse(String(init?.body)) as { message: Push };
    pushed.push(message);
    const { status, body } = answer(message.token);
    return new Response(JSON.stringify(body ?? { name: 'sent' }), { status });
  });
  const phone = (userId: string, id: string, more: object = {}) =>
    service.registerDevice(userId, {
      token: `synthetic-token-${id.padEnd(12, '0')}`,
      installationId: `synthetic-install-${id.padEnd(12, '0')}`,
      overlayOptIn: false,
      notificationOptIn: true,
      notificationsEnabled: true,
      ...more,
    });
  return { service, devices, pushed, phone };
}

const alert = { alertId: 'm1', coupleId: 'c1', route: '/chat?messageId=m1', tag: 'chat:c1' };

describe('what leaves for the lock screen', () => {
  afterEach(() => jest.restoreAllMocks());

  it('sends no line of a drawing that is only for inside the app, not even to a wallpaper', async () => {
    const { service, pushed, phone } = build();
    await phone('priya', 'a', { wallpaperOptIn: true });
    const drawing = {
      id: 'd1',
      coupleId: 'c1',
      createdAt: new Date(),
      strokes: [{ color: '#C13E6B', width: 4, points: [{ x: 0.5, y: 0.5 }], emoji: '🌹' }],
    };
    await service.sendDrawing('priya', drawing as never);
    await service.sendDrawing('priya', { ...drawing, id: 'd2', appOnly: true } as never);
    expect(pushed[0]!.data).toMatchObject({ ink: expect.any(String), stamps: '0🌹' });
    expect(pushed[1]!.data).toMatchObject({ kind: 'drawing-saved', drawingId: 'd2' });
    for (const key of ['ink', 'stamps', 'preview']) expect(pushed[1]!.data).not.toHaveProperty(key);
  });

  it('names the kind of thing and nothing a stranger could read', async () => {
    const { service, pushed, phone } = build();
    await phone('priya', 'a');
    await service.sendAlertPush('priya', 'message', alert);
    await service.sendAlertPush('priya', 'love-note', alert);
    await service.sendAlertPush('priya', 'reaction', alert);
    await service.sendAlertPush('priya', 'drawing-reaction', alert);
    await service.alertInviteRequest('priya', 'c1', new Date(), new Date(Date.now() + 60_000));
    await service.alertConnected('priya', 'c1');
    await service.sendMoodCard('priya', { eventId: 'e1', coupleId: 'c1', actionType: 'mood' });
    await service.sendMoodCard('priya', { eventId: 'e2', coupleId: 'c1', actionType: 'rose' });
    await service.sendMoodCard('priya', { eventId: 'e3', coupleId: 'c1', actionType: 'knock' });
    expect(pushed).toHaveLength(9);
    expect(pushed[0]!.data).toMatchObject({
      title: 'New message in Feelmii',
      recipientId: 'priya',
    });
    expect(pushed[4]!.data.title).toBe('Connection request received');
    for (const { data } of pushed) {
      expect(JSON.stringify(data)).not.toMatch(/angry|sad|hug|Aarav|matchCode|inviteCode|@/i);
      expect(Object.values(data).every((value) => typeof value === 'string')).toBe(true);
    }
  });

  it('stays quiet for a kind that is switched off and in quiet hours, on that phone only', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-27T18:30:00.000Z') }); // midnight in Delhi
    try {
      const { service, pushed, phone } = build();
      await phone('priya', 'loud');
      await phone('priya', 'nomessages', { mutedKinds: ['messages'] });
      await phone('priya', 'asleep', { quietFrom: 1320, quietTo: 420, timeZone: 'Asia/Kolkata' });
      await phone('priya', 'awake', {
        quietFrom: 1320,
        quietTo: 420,
        timeZone: 'America/New_York',
      });
      await service.sendAlertPush('priya', 'message', alert);
      expect(pushed.map(({ token }) => token.replace(/^synthetic-token-|0+$/g, '')).sort()).toEqual(
        ['awake', 'loud'],
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('knows quiet hours that run over midnight, and none when both ends are the same', () => {
    const at = (time: string) => new Date(`2026-12-27T${time}:00.000Z`);
    const night = { quietFrom: 22 * 60, quietTo: 7 * 60, timeZone: 'UTC' };
    expect(
      [at('21:59'), at('22:00'), at('06:59'), at('07:00')].map((t) => isQuietNow(night, t)),
    ).toEqual([false, true, true, false]);
    expect(isQuietNow({ quietFrom: 60, quietTo: 60 }, at('01:00'))).toBe(false);
    expect(isQuietNow({ quietFrom: 0, quietTo: 1439, timeZone: 'No/Where' }, at('12:00'))).toBe(
      true,
    );
  });

  it('forgets a phone that is gone, and keeps one Google only stumbled over', async () => {
    const error = (errorCode: string) => ({
      error: {
        status: 'X',
        details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode }],
      },
    });
    const { service, devices, phone } = build((token) =>
      token.includes('gone')
        ? { status: 404, body: error('UNREGISTERED') }
        : { status: 400, body: error('INVALID_ARGUMENT') },
    );
    await phone('priya', 'gone');
    await phone('priya', 'stumbled');
    await service.sendAlertPush('priya', 'message', alert);
    expect((await devices.listForUser('priya')).map(({ token }) => token)).toEqual([
      expect.stringContaining('stumbled'),
    ]);
  });

  it('takes back what is shown when it is over, and everything after a new password', async () => {
    const { service, devices, pushed, phone } = build();
    await phone('priya', 'a');
    await service.withdrawPush('priya', { coupleId: 'c1' });
    expect(pushed[0]!.data).toMatchObject({ kind: 'notification-cancel', coupleId: 'c1' });
    expect(await service.withdrawPush('priya', {})).toBe(false);
    await service.forgetDevices('priya');
    expect(pushed[1]!.data).toMatchObject({ kind: 'notification-cancel', everything: '1' });
    expect(await devices.listForUser('priya')).toHaveLength(0);
  });

  it('lets nobody sign another person’s phone off', async () => {
    const { service, devices, phone } = build();
    await phone('priya', 'a');
    const [device] = await devices.listForUser('priya');
    await service.revokeDeviceInstallation(device!.installationId, device!.token, 'stranger');
    expect(await devices.listForUser('priya')).toHaveLength(1);
    await service.revokeDeviceInstallation(device!.installationId, device!.token, 'priya');
    expect(await devices.listForUser('priya')).toHaveLength(0);
  });
});
