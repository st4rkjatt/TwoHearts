import { InMemoryAppNotificationsRepository } from './app-notification.repository';
import { InMemoryNotificationDeviceRepository } from './notification-device.repository';
import { NotificationsService } from './notifications.service';

const pause = () => new Promise((resolve) => setTimeout(resolve, 2));

function build() {
  const service = new NotificationsService(
    new InMemoryNotificationDeviceRepository(),
    new InMemoryAppNotificationsRepository(),
  );
  const message = async (messageId: string, kind: 'chat' | 'love-note' = 'chat') => {
    await service.notifyMessageSent({
      recipientUserId: 'priya',
      actorUserId: 'aarav',
      coupleId: 'c1',
      messageId,
      kind,
      content: '',
    });
    await pause();
  };
  const inbox = (filter?: 'all' | 'unread') =>
    service.listGroupedInbox('priya', 20, filter ?? 'all');
  return { service, message, inbox };
}

describe('one row for a conversation', () => {
  it('shows five messages as one, clears them when read, and leaves a sixth unread', async () => {
    const { service, message, inbox } = build();
    await message('note', 'love-note');
    for (const id of ['m1', 'm2', 'm3', 'm4', 'm5']) await message(id);
    const before = await inbox();
    expect(before.notifications).toHaveLength(2);
    expect(before.notifications[0]).toMatchObject({
      title: 'Your partner sent 5 messages',
      count: 5,
    });
    expect(before.unreadCount).toBe(6);

    // The phone read five; the sixth came while it was telling so.
    await message('m6');
    await service.markMessagesRead('priya', ['m1', 'm2', 'm3', 'm4', 'm5']);
    const after = await inbox();
    expect(after.notifications[0]).toMatchObject({ entityId: 'm6', count: 1 });
    expect(after.notifications[0]!.readAt).toBeUndefined();
    expect(after.notifications[1]).toMatchObject({ count: 5, readAt: expect.any(Date) });
    expect(after.unreadCount).toBe(2);
    // The love note keeps its own state.
    expect((await inbox('unread')).notifications).toHaveLength(2);
  });

  it('deletes and marks a whole row up to the moment it was shown', async () => {
    const { service, message, inbox } = build();
    await message('m1');
    await message('m2');
    const [row] = (await inbox()).notifications;
    await message('m3');
    await service.markChatGroupRead('priya', 'c1', row!.createdAt.toISOString());
    expect((await inbox()).unreadCount).toBe(1);
    await service.deleteChatGroup('priya', 'c1', row!.createdAt.toISOString(), true);
    expect((await inbox()).notifications[0]).toMatchObject({ entityId: 'm3', count: 1 });
    expect((await inbox()).notifications).toHaveLength(1);
  });

  it('takes the buttons off a request that is settled or ran out', async () => {
    const { service, inbox } = build();
    const ask = (coupleId: string, expiresAt: Date) =>
      service.notifyInviteRequest({
        recipientUserId: 'priya',
        actorUserId: 'aarav',
        coupleId,
        matchCode: '42',
        matchEmoji: '🌹',
        requestedAt: new Date(),
        expiresAt,
      });
    await ask('answered', new Date(Date.now() + 60_000));
    await ask('late', new Date(Date.now() - 1));
    await service.settleInvite('priya', 'answered');
    const rows = (await inbox()).notifications;
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({ targetParams: { kind: 'invite_settled' }, targetRoute: '/home' });
      expect(row.readAt).toBeTruthy();
    }
  });
});
