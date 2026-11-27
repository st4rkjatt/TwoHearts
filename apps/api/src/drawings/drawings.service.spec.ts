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

  it('stores a private vector drawing idempotently and records delivery, opening, and dismissal separately', async () => {
    const { service, a, b, auth, input } = await setup();
    const sent = await service.create(auth(a), input);
    expect(sent).toMatchObject({
      duplicate: false,
      drawing: { deliveryStatus: 'pending', strokes: input.strokes },
    });
    expect(await service.create(auth(a), input)).toMatchObject({
      duplicate: true,
      drawing: { id: sent.drawing.id },
    });
    expect(await service.list(auth(b))).toHaveLength(1);
    await expect(service.markDelivered(auth(a), sent.drawing.id)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(await service.markDelivered(auth(b), sent.drawing.id)).toMatchObject({
      deliveryStatus: 'delivered',
      deliveredAt: expect.any(Date),
    });
    expect(await service.markOpened(auth(b), sent.drawing.id)).toMatchObject({
      openedAt: expect.any(Date),
    });
    expect(await service.markDismissed(auth(b), sent.drawing.id)).toMatchObject({
      openedAt: expect.any(Date),
      dismissedAt: expect.any(Date),
    });
    await expect(service.markDismissed(auth(a), sent.drawing.id)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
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
