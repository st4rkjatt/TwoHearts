import { ForbiddenException } from '@nestjs/common';

import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { InMemoryAppNotificationsRepository } from './app-notification.repository';
import { InMemoryNotificationDeviceRepository } from './notification-device.repository';
import { NotificationsService } from './notifications.service';

import { encodeWallpaperInk } from './wallpaper-ink';

describe('NotificationsService', () => {
  it('registers opted-in devices idempotently and transfers a refreshed installation safely', async () => {
    const repository = new InMemoryNotificationDeviceRepository();
    const service = new NotificationsService(repository);
    const input = {
      token: 'fcm-device-token-for-test-0001',
      installationId: 'install-uuid-000000000001',
      overlayOptIn: true,
      notificationOptIn: false,
      notificationsEnabled: false,
    };

    await expect(service.registerDevice('rahul', input)).resolves.toEqual({ registered: true });
    await expect(service.registerDevice('rahul', input)).resolves.toEqual({ registered: true });
    expect(await repository.listForUser('rahul')).toHaveLength(1);

    await service.registerDevice('priya', { ...input, token: 'fcm-device-token-for-test-0002' });
    expect(await repository.listForUser('rahul')).toHaveLength(0);
    expect(await repository.listForUser('priya')).toMatchObject([
      { installationId: input.installationId, overlayOptIn: true, notificationOptIn: false },
    ]);
    await service.revokeDeviceInstallation(input.installationId, 'unrelated-fcm-token-000000');
    expect(await repository.listForUser('priya')).toHaveLength(1);
    await service.revokeDeviceInstallation(input.installationId, 'fcm-device-token-for-test-0002');
    expect(await repository.listForUser('priya')).toHaveLength(0);
  });

  it('removes registrations when both independent opt-ins are off', async () => {
    const repository = new InMemoryNotificationDeviceRepository();
    const service = new NotificationsService(repository);
    const input = {
      token: 'fcm-device-token-for-test-0003',
      installationId: 'install-uuid-000000000003',
      overlayOptIn: true,
      notificationOptIn: true,
      notificationsEnabled: true,
    };
    await service.registerDevice('user-1', input);
    await expect(
      service.registerDevice('user-1', { ...input, overlayOptIn: false, notificationOptIn: false }),
    ).resolves.toEqual({ registered: false });
    expect(await repository.listForUser('user-1')).toHaveLength(0);
  });

  it('produces valid bounded JSON previews up to 10 downsampled strokes within 2800 chars', () => {
    const service = new NotificationsService(new InMemoryNotificationDeviceRepository());
    const strokes = Array.from({ length: 12 }, (_, strokeIndex) => ({
      color: strokeIndex % 2 === 0 ? '#B94F73' : '#4E7659',
      width: 6,
      points: Array.from({ length: 60 }, (_, pointIndex) => ({
        x: pointIndex / 59,
        y: strokeIndex / 11,
      })),
    }));
    const raw = service.compactPreview(strokes);
    expect(raw.length).toBeLessThanOrEqual(2800);
    const parsed = JSON.parse(raw) as Array<{ points: Array<{ x: number; y: number }> }>;
    expect(parsed.length).toBeGreaterThan(4);
    expect(parsed.length).toBeLessThanOrEqual(10);
    expect(parsed[0]?.points[0]).toEqual({ x: 0, y: 0 });
    expect(parsed[0]?.points.at(-1)).toEqual({ x: 1, y: 0 });
  });

  it('fits every stroke in a single wallpaper push including dots, eraser and endpoints', () => {
    const strokes = Array.from({ length: 100 }, (_, i) => ({
      color: '#cb327a', width: 5, eraser: i === 99,
      points: i === 0 ? [{ x: .5, y: .5 }] : Array.from({ length: 100 }, (_, n) => ({ x: n / 99, y: 1 - n / 99 })),
    }));
    const { ink: wire, stamps } = encodeWallpaperInk(strokes);
    expect(stamps).toBeUndefined();
    expect(wire.length).toBeLessThanOrEqual(2880);
    const buf = Buffer.from(wire, 'base64');
    let pos = 0;
    for (let i = 0; i < 100; i++) {
      expect(buf.readUIntBE(pos, 3)).toBe(i === 99 ? 0xffffff : 0xcb327a);
      const count = buf.readUInt16BE(pos + 4);
      pos += 6;
      expect([...buf.subarray(pos, pos + 2)]).toEqual(i ? [0, 255] : [128, 128]);
      pos += count * 2;
      expect([...buf.subarray(pos - 2, pos)]).toEqual(i ? [255, 0] : [128, 128]);
    }
    expect(pos).toBe(buf.length);
  });

  it('keeps the turns of a filled shape when there is too much for one push', () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({ x: [0.2, 0.8, 0.8, 0.2][i % 4]!, y: 0.2 + Math.floor(i / 2) / 60 }));
    const curve = Array.from({ length: 700 }, (_, i) => ({ x: i / 699, y: 0.5 + Math.sin(i / 60) / 5 }));
    const line = { color: '#199DAD', width: 9 };
    const strokes = [
      { ...line, points: rows },
      ...Array.from({ length: 199 }, () => ({ ...line, points: curve.slice(0, 20) })),
    ];
    for (const some of [strokes.slice(0, 1).concat({ ...line, points: curve }, { ...line, points: curve }), strokes]) {
      const { ink } = encodeWallpaperInk(some);
      const buf = Buffer.from(ink, 'base64');
      expect(buf.length).toBeLessThanOrEqual(2160);
      expect(buf.readUInt16BE(4)).toBe(rows.length);
      let lines = 0;
      for (let pos = 0; pos < buf.length; lines++) pos += 6 + buf.readUInt16BE(pos + 4) * 2;
      expect(lines).toBe(some.length);
    }
  });

  it('sends emoji beside the ink, by the line they stand on, and stays within one message', () => {
    const dot = { color: '#C13E6B', width: 9, points: [{ x: 0.5, y: 0.5 }] };
    const { ink, stamps } = encodeWallpaperInk([
      { ...dot, points: [] },
      dot,
      { ...dot, emoji: '❤️', points: [...dot.points, { x: 1, y: 1 }] },
      dot,
      { ...dot, emoji: '🌹' },
    ]);
    expect(stamps).toBe('1❤️,3🌹');
    // Four dots of 8 bytes: what an app that knows no emoji still reads.
    expect(Buffer.from(ink, 'base64')).toHaveLength(32);
    const many = encodeWallpaperInk(Array.from({ length: 100 }, () => ({ ...dot, emoji: '👩‍❤️‍👨' })));
    expect(Buffer.byteLength(many.stamps!)).toBeLessThanOrEqual(800);
    expect(Buffer.from(many.ink, 'base64')).toHaveLength(many.stamps!.split(',').length * 8);
  });

  it('creates deduped inbox notifications with snippets, enforces ownership, and tracks unread counts', async () => {
    const users = new UsersService(new InMemoryUsersRepository());
    const rahul = await users.create({
      email: 'rahul@example.test',
      passwordHash: 'hash',
      displayName: 'Rahul',
      city: 'Delhi',
    });
    const priya = await users.create({
      email: 'priya@example.test',
      passwordHash: 'hash',
      displayName: 'Priya',
      city: 'Mumbai',
    });
    const service = new NotificationsService(
      new InMemoryNotificationDeviceRepository(),
      new InMemoryAppNotificationsRepository(),
      users,
    );

    const drawFirst = await service.notifyDrawingSaved({
      recipientUserId: priya.id,
      actorUserId: rahul.id,
      coupleId: 'couple-1',
      drawingId: 'draw-1',
      title: 'Morning heart',
    });
    const drawDup = await service.notifyDrawingSaved({
      recipientUserId: priya.id,
      actorUserId: rahul.id,
      coupleId: 'couple-1',
      drawingId: 'draw-1',
      title: 'Morning heart',
    });
    expect(drawFirst.created).toBe(true);
    expect(drawDup.created).toBe(false);
    expect(drawFirst.notification).toMatchObject({
      kind: 'drawing',
      title: 'Rahul sent a drawing',
      body: 'Morning heart',
      targetRoute: '/drawing',
      targetParams: { drawingId: 'draw-1', source: 'notification' },
    });

    const longNote = `I miss you Priya ${'❤️ '.repeat(40)}`;
    const noteRes = await service.notifyMessageSent({
      recipientUserId: priya.id,
      actorUserId: rahul.id,
      coupleId: 'couple-1',
      messageId: 'msg-1',
      kind: 'love-note',
      content: longNote,
    });
    expect(noteRes.notification.title).toBe('Rahul sent a love note');
    expect(noteRes.notification.body.length).toBeLessThanOrEqual(90);
    expect(noteRes.notification.body.endsWith('…')).toBe(true);
    expect(noteRes.unreadCount).toBe(2);

    expect((await service.listInbox(priya.id, 20, 'drawing')).notifications).toHaveLength(1);
    expect((await service.listInbox(priya.id, 20, 'notes')).notifications).toHaveLength(1);

    await expect(
      service.markNotificationRead(rahul.id, noteRes.notification.id),
    ).rejects.toBeInstanceOf(ForbiddenException);

    const afterOpenDrawing = await service.markDrawingNotificationRead(priya.id, 'draw-1');
    expect(afterOpenDrawing).toBe(1);

    const readNote = await service.markNotificationRead(priya.id, noteRes.notification.id);
    expect(readNote.unreadCount).toBe(0);
    expect(readNote.notification.readAt).toBeInstanceOf(Date);

    await service.notifyPartnerConnected({
      recipientUserId: priya.id,
      actorUserId: rahul.id,
      coupleId: 'couple-1',
    });
    expect(await service.unreadCount(priya.id)).toBe(1);
    expect(await service.markAllNotificationsRead(priya.id)).toEqual({
      unreadCount: 0,
      updatedCount: 1,
    });
  });

  it('verifies overlay action device secrets in constant time and records mood/interaction notifications', async () => {
    const users = new UsersService(new InMemoryUsersRepository());
    const rahul = await users.create({
      email: 'rahul-hug@example.test',
      passwordHash: 'hash',
      displayName: 'Rahul',
      city: 'Delhi',
    });
    const priya = await users.create({
      email: 'priya-hug@example.test',
      passwordHash: 'hash',
      displayName: 'Priya',
      city: 'Mumbai',
    });
    const devices = new InMemoryNotificationDeviceRepository();
    const service = new NotificationsService(
      devices,
      new InMemoryAppNotificationsRepository(),
      users,
    );

    await service.registerDevice(priya.id, {
      token: 'fcm-device-token-for-hug-test-0001',
      installationId: 'install-uuid-hug-000001',
      overlayOptIn: true,
      notificationOptIn: true,
      notificationsEnabled: true,
      overlayActionSecret: 'super-secret-overlay-action-32bytes',
    });

    await expect(
      service.verifyOverlayActionDevice(
        'install-uuid-hug-000001',
        'wrong-secret-000000000000000000',
      ),
    ).resolves.toBeNull();
    await expect(
      service.verifyOverlayActionDevice(
        'install-uuid-hug-000001',
        'super-secret-overlay-action-32bytes',
      ),
    ).resolves.toBe(priya.id);

    const moodNotif = await service.notifyMoodUpdate({
      recipientUserId: rahul.id,
      actorUserId: priya.id,
      coupleId: 'couple-hug',
      mood: 'angry',
    });
    expect(moodNotif.notification.targetRoute).toBe('/home');
    expect(moodNotif.notification.body).toBe('Priya is feeling angry');

    const hugNotif = await service.notifyCoupleInteraction({
      recipientUserId: rahul.id,
      actorUserId: priya.id,
      coupleId: 'couple-hug',
      interactionKind: 'hug',
    });
    expect(hugNotif.notification.title).toBe('Priya sent you a warm hug');
  });
});
