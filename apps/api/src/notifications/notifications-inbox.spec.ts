import { ForbiddenException, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';

import { InMemoryAppNotificationsRepository } from './app-notification.repository';
import { InMemoryNotificationDeviceRepository } from './notification-device.repository';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

describe('the notification inbox', () => {
  const make = async (count: number) => {
    const service = new NotificationsService(
      new InMemoryNotificationDeviceRepository(),
      new InMemoryAppNotificationsRepository(),
    );
    for (let i = 0; i < count; i += 1) {
      await service.notifyPartnerConnected({
        recipientUserId: 'mine',
        actorUserId: 'theirs',
        coupleId: `c-${i}`,
      });
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    return service;
  };

  it('deletes one of my own, and nobody else can', async () => {
    const service = await make(2);
    const [first] = (await service.listInbox('mine')).notifications;
    await expect(service.deleteNotification('theirs', first!.id)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(service.deleteNotification('mine', first!.id)).resolves.toEqual({
      deleted: true,
      id: first!.id,
      unreadCount: 1,
    });
    expect((await service.listInbox('mine')).notifications).toHaveLength(1);
  });

  it('clears only what was read, and only mine', async () => {
    const service = await make(3);
    const [first] = (await service.listInbox('mine')).notifications;
    await service.markNotificationRead('mine', first!.id);
    expect((await service.clearReadNotifications('theirs')).deletedCount).toBe(0);
    expect(await service.clearReadNotifications('mine')).toEqual({
      deletedCount: 1,
      unreadCount: 2,
    });
    expect((await service.listInbox('mine')).notifications).toHaveLength(2);
  });

  it('filters partner and mood notices, and pages through older ones', async () => {
    const service = await make(3);
    expect((await service.listInbox('mine', 10, 'moods')).notifications).toHaveLength(0);
    const page = await service.listInbox('mine', 2, 'partner');
    expect(page.notifications).toHaveLength(2);
    const rest = await service.listInbox('mine', 2, 'partner', page.nextCursor);
    expect(rest.notifications).toHaveLength(1);
    expect(rest.nextCursor).toBeUndefined();
    expect((await service.listInbox('mine', 10, 'all', 'not a date')).notifications).toHaveLength(
      3,
    );
  });

  it('matches the fixed delete paths before an id', () => {
    const proto = NotificationsController.prototype as unknown as Record<string, object>;
    const deletes = Object.getOwnPropertyNames(proto)
      .filter((name) => Reflect.getMetadata(METHOD_METADATA, proto[name]!) === RequestMethod.DELETE)
      .map((name) => Reflect.getMetadata(PATH_METADATA, proto[name]!) as string);
    expect(deletes).toEqual(['read', 'chat', 'devices', ':id']);
  });
});
