import { BadRequestException, ForbiddenException } from '@nestjs/common';

import { AuthenticatedRequestUser } from '../auth/auth.types';
import { InMemoryCouplesRepository } from '../couples/couples.repository';
import { CouplesService } from '../couples/couples.service';
import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { CreateDrawingDto } from './drawing.dto';
import { InMemoryDrawingsRepository } from './drawings.repository';
import { DrawingsService } from './drawings.service';

describe('DrawingsService', () => {
  const setup = async () => {
    const users = new UsersService(new InMemoryUsersRepository());
    const couples = new CouplesService(users, new InMemoryCouplesRepository());
    const repository = new InMemoryDrawingsRepository();
    const service = new DrawingsService(couples, repository);
    const create = (email: string, displayName: string) =>
      users.create({ email, passwordHash: 'test-hash', displayName, city: 'Test City' });
    const a = await create('a@example.test', 'A');
    const b = await create('b@example.test', 'B');
    const c = await create('c@example.test', 'C');
    const d = await create('d@example.test', 'D');
    for (const [owner, partner] of [
      [a, b],
      [c, d],
    ] as const) {
      const code = await couples.generatePairingCode({ id: owner.id, email: owner.email });
      await couples.connect({ id: partner.id, email: partner.email }, code.pairingCode);
    }
    const auth = (user: typeof a): AuthenticatedRequestUser => ({ id: user.id, email: user.email });
    const input: CreateDrawingDto = {
      title: 'A little sketch',
      backgroundColor: '#FFFFFF',
      clientDrawingId: 'drawing-client-0001',
      strokes: [
        {
          color: '#B94F73',
          width: 5,
          points: [
            { x: 0.1, y: 0.2 },
            { x: 0.8, y: 0.9 },
          ],
        },
      ],
    };
    return { service, a, b, c, d, auth, input };
  };

  it('returns the latest partner sketch for the lock screen, even after many outgoing drawings', async () => {
    const { service, a, b, c, auth, input } = await setup();
    const fromA = await service.create(auth(a), input);
    for (let i = 0; i < 52; i++) {
      await service.create(auth(b), { ...input, clientDrawingId: `another-drawing-${i}` });
    }
    expect((await service.latestForWallpaper(auth(b))).drawing?.id).toBe(fromA.drawing.id);
    expect((await service.latestForWallpaper(auth(c))).drawing).toBeNull();
    await service.remove(auth(a), fromA.drawing.id);
    expect((await service.latestForWallpaper(auth(b))).drawing).toBeNull();
  });

  it('stores a private vector drawing idempotently and records delivery, opening, and dismissal separately', async () => {
    const { service, a, b, auth, input } = await setup();
    const sent = await service.create(auth(a), input);
    expect(sent).toMatchObject({
      duplicate: false,
      drawing: { deliveryStatus: 'pending', strokes: input.strokes, openCount: 0 },
    });
    expect(await service.create(auth(a), input)).toMatchObject({
      duplicate: true,
      drawing: { id: sent.drawing.id },
    });
    expect(await service.list(auth(b))).toHaveLength(1);
    await expect(service.markDelivered(auth(a), sent.drawing.id)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    const deliveredFirst = await service.markDelivered(auth(b), sent.drawing.id, {
      channel: 'fcm',
      overlayOutcome: 'hidden_keyguard',
    });
    expect(deliveredFirst).toMatchObject({
      deliveryStatus: 'delivered',
      deliveredAt: expect.any(Date),
      deliveryChannel: 'fcm',
      overlayOutcome: 'hidden_keyguard',
    });
    const deliveredRetry = await service.markDelivered(auth(b), sent.drawing.id, {
      channel: 'history_sync',
    });
    expect(deliveredRetry.deliveredAt?.getTime()).toBe(deliveredFirst.deliveredAt?.getTime());
    expect(deliveredRetry.deliveryChannel).toBe('fcm');

    expect(
      await service.markOpened(auth(b), sent.drawing.id, { source: 'notification' }),
    ).toMatchObject({
      openedAt: expect.any(Date),
      openSource: 'notification',
      openCount: 1,
    });
    expect(await service.markOpened(auth(b), sent.drawing.id, { source: 'history' })).toMatchObject(
      {
        openSource: 'notification',
        openCount: 2,
      },
    );
    expect(await service.markDismissed(auth(b), sent.drawing.id)).toMatchObject({
      openedAt: expect.any(Date),
      dismissedAt: expect.any(Date),
    });
    await expect(service.markDismissed(auth(a), sent.drawing.id)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('backfills delivery on dismiss, computes couple analytics, and recovers from duplicate-key race', async () => {
    const { service, a, b, c, auth, input } = await setup();
    const sent = await service.create(auth(a), input);
    const dismissed = await service.markDismissed(auth(b), sent.drawing.id, {
      overlayOutcome: 'blocked_os',
    });
    expect(dismissed).toMatchObject({
      deliveryStatus: 'delivered',
      deliveredAt: expect.any(Date),
      dismissedAt: expect.any(Date),
      overlayOutcome: 'blocked_os',
    });

    const analytics = await service.getAnalytics(auth(a));
    expect(analytics).toMatchObject({
      total: 1,
      pendingCount: 0,
      deliveredCount: 1,
      openedCount: 0,
      dismissedCount: 1,
      byOverlayOutcome: { blocked_os: 1 },
    });
    expect(await service.getAnalytics(auth(c))).toMatchObject({ total: 0 });

    const racingRepository = new InMemoryDrawingsRepository();
    const users = new UsersService(new InMemoryUsersRepository());
    const couples = new CouplesService(users, new InMemoryCouplesRepository());
    const owner = await users.create({
      email: 'race-a@example.test',
      passwordHash: 'test-hash',
      displayName: 'Race A',
      city: 'City',
    });
    const partner = await users.create({
      email: 'race-b@example.test',
      passwordHash: 'test-hash',
      displayName: 'Race B',
      city: 'City',
    });
    const code = await couples.generatePairingCode({ id: owner.id, email: owner.email });
    await couples.connect({ id: partner.id, email: partner.email }, code.pairingCode);
    const raceService = new DrawingsService(couples, racingRepository);
    const firstSave = await raceService.create({ id: owner.id, email: owner.email }, input);
    jest
      .spyOn(racingRepository, 'findByClientId')
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(firstSave.drawing);
    jest.spyOn(racingRepository, 'create').mockRejectedValueOnce({ code: 11000 });
    await expect(
      raceService.create({ id: owner.id, email: owner.email }, input),
    ).resolves.toMatchObject({
      duplicate: true,
      drawing: { id: firstSave.drawing.id },
    });
  });

  it('prevents cross-couple access and oversized drawings', async () => {
    const { service, a, c, d, auth, input } = await setup();
    const sent = await service.create(auth(a), input);
    expect(await service.list(auth(c))).toHaveLength(0);
    await expect(service.markDelivered(auth(d), sent.drawing.id)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(service.markOpened(auth(d), sent.drawing.id)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    const huge = {
      ...input,
      clientDrawingId: 'drawing-client-large',
      strokes: Array.from({ length: 100 }, () => ({
        color: '#123456',
        width: 5,
        points: Array.from({ length: 800 }, () => ({ x: 0.5, y: 0.5 })),
      })),
    };
    await expect(service.create(auth(a), huge)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.create({ id: 'unpaired', email: '' }, input)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
