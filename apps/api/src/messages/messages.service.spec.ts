import { ForbiddenException, HttpException } from '@nestjs/common';

import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { InMemoryCouplesRepository } from '../couples/couples.repository';
import { CouplesService } from '../couples/couples.service';
import { AuthenticatedRequestUser } from '../auth/auth.types';
import { InMemoryMessagesRepository } from './messages.repository';
import { MessageRateLimiter } from './message-rate-limiter';
import { MessagesService } from './messages.service';

describe('MessagesService', () => {
  const setup = async (maxMessages = 100) => {
    const users = new UsersService(new InMemoryUsersRepository());
    const couples = new CouplesService(users, new InMemoryCouplesRepository());
    const repository = new InMemoryMessagesRepository();
    const service = new MessagesService(couples, repository, new MessageRateLimiter(maxMessages));
    const create = (email: string, displayName: string) =>
      users.create({ email, passwordHash: 'test-hash', displayName, city: 'Test City' });
    const a = await create('a@example.test', 'A');
    const b = await create('b@example.test', 'B');
    const c = await create('c@example.test', 'C');
    const d = await create('d@example.test', 'D');
    const connect = async (owner: typeof a, partner: typeof b) => {
      const code = await couples.generatePairingCode({ id: owner.id, email: owner.email });
      await couples.connect({ id: partner.id, email: partner.email }, code.pairingCode);
    };
    await connect(a, b);
    await connect(c, d);
    const auth = (user: typeof a): AuthenticatedRequestUser => ({ id: user.id, email: user.email });
    return { service, repository, couples, a, b, c, d, auth };
  };

  it('keeps messages scoped to a couple, supports idempotent sends and shared reactions', async () => {
    const { service, a, b, c, auth } = await setup();
    const input = {
      kind: 'love-note' as const,
      content: ' Thinking of you ',
      clientMessageId: 'message-client-0001',
    };
    const first = await service.send(auth(a), input);
    expect(first).toMatchObject({ created: true, message: { content: 'Thinking of you' } });
    expect(await service.send(auth(a), input)).toMatchObject({
      created: false,
      message: { id: first.message.id },
    });
    await service.send(auth(a), {
      kind: 'chat',
      content: 'hello',
      clientMessageId: 'message-client-0002',
    });
    expect((await service.list(auth(b))).messages).toHaveLength(2);
    expect((await service.list(auth(c))).messages).toHaveLength(0);
    await expect(service.setReaction(auth(c), first.message.id, '❤️')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(await service.setReaction(auth(b), first.message.id, '🥰')).toMatchObject({
      reactions: [{ userId: b.id, emoji: '🥰' }],
    });
  });

  it('refuses a message that was written for another couple', async () => {
    const { service, repository, couples, a, b, c, auth } = await setup();
    const oldCouple = (await couples.getMyCouple(auth(a)))!.id;
    const otherCouple = (await couples.getMyCouple(auth(c)))!.id;
    const write = (coupleId?: string) => ({
      kind: 'chat' as const,
      content: 'only for you',
      clientMessageId: `message-client-${coupleId ?? 'none'}`.slice(0, 64),
      ...(coupleId ? { coupleId } : {}),
    });
    await expect(service.send(auth(a), write(otherCouple))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(await service.send(auth(a), write(oldCouple))).toMatchObject({ created: true });
    expect(await service.send(auth(a), write())).toMatchObject({ created: true });

    // The same two people, but a new connection: the waiting message stays with the old one.
    await couples.unpair(auth(b));
    const code = await couples.generatePairingCode(auth(a));
    const next = await couples.connect(auth(b), code.pairingCode);
    const late = { ...write(oldCouple), clientMessageId: 'message-client-late-retry' };
    await expect(service.send(auth(a), late)).rejects.toBeInstanceOf(ForbiddenException);
    expect(await repository.list(next.id, 10)).toEqual([]);
  });

  it('paginates messages and rejects invalid cursors', async () => {
    const { service, a, auth } = await setup(100);
    for (let index = 0; index < 35; index += 1) {
      await service.send(auth(a), {
        kind: 'chat',
        content: `message ${index}`,
        clientMessageId: `message-client-${String(index).padStart(4, '0')}`,
      });
    }
    const first = await service.list(auth(a));
    expect(first.messages).toHaveLength(30);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = await service.list(auth(a), first.nextCursor ?? undefined);
    expect(second.messages).toHaveLength(5);
    expect(second.nextCursor).toBeNull();
    await expect(service.list(auth(a), 'not-a-cursor')).rejects.toBeInstanceOf(HttpException);
  });

  it('requires an active couple and rate limits sends per sender', async () => {
    const { service, a, auth } = await setup(2);
    await expect(service.list({ id: 'unpaired', email: '' })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    for (let index = 0; index < 2; index += 1)
      await service.send(auth(a), {
        kind: 'chat',
        content: 'hello',
        clientMessageId: `rate-limit-client-${index}`,
      });
    await expect(
      service.send(auth(a), {
        kind: 'chat',
        content: 'again',
        clientMessageId: 'rate-limit-client-3',
      }),
    ).rejects.toBeInstanceOf(HttpException);
    await expect(
      service.send(
        { id: 'unpaired', email: '' },
        { kind: 'chat', content: 'hello', clientMessageId: 'rate-limit-client-4' },
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
