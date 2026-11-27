import { InMemoryNotificationDeviceRepository } from './notification-device.repository';
import { NotificationsService } from './notifications.service';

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
});
