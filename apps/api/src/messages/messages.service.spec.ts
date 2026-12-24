import { ForbiddenException, HttpException } from '@nestjs/common';

import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { InMemoryCouplesRepository } from '../couples/couples.repository';
import { CouplesService } from '../couples/couples.service';
import { AuthenticatedRequestUser } from '../auth/auth.types';
import { InMemoryMessagesRepository } from './messages.repository';
import { InMemoryChatKeys, SEALED_TEXT } from './chat-keys';
import { InMemoryMessageFiles } from './message-files';
import { MessageRateLimiter } from './message-rate-limiter';
import { MessagesService } from './messages.service';

describe('MessagesService', () => {
  const setup = async (maxMessages = 100) => {
    const users = new UsersService(new InMemoryUsersRepository());
    const couples = new CouplesService(users, new InMemoryCouplesRepository());
    const repository = new InMemoryMessagesRepository();
    const service = new MessagesService(
      couples,
      repository,
      new MessageRateLimiter(maxMessages),
      new InMemoryMessageFiles(),
      new InMemoryChatKeys(),
    );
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

  describe('edit, delete and clear', () => {
    let made = 0;
    const setupChat = async () => {
      const all = await setup();
      const say = async (user: typeof all.a, content: string) =>
        (
          await all.service.send(all.auth(user), {
            kind: 'chat',
            content,
            clientMessageId: `edit-delete-client-${(made += 1)}`,
          })
        ).message;
      const seen = async (user: typeof all.a) =>
        (await all.service.list(all.auth(user))).messages.map(({ content }) => content);
      return { ...all, say, seen };
    };

    it('edits only what one wrote oneself, and says that it was edited', async () => {
      const { service, a, b, c, auth, say, seen } = await setupChat();
      const message = await say(a, 'helo');
      for (const other of [b, c])
        await expect(service.edit(auth(other), message.id, 'x')).rejects.toBeInstanceOf(
          ForbiddenException,
        );
      await expect(service.edit(auth(a), message.id, '   ')).rejects.toBeInstanceOf(HttpException);
      const edited = await service.edit(auth(a), message.id, ' hello ');
      expect(edited).toMatchObject({ content: 'hello', editedAt: expect.any(Date) });
      expect(edited.createdAt).toEqual(message.createdAt);
      expect(await seen(b)).toEqual(['hello']);
      const same = await say(a, 'same');
      expect((await service.edit(auth(a), same.id, 'same')).editedAt).toBeUndefined();
    });

    it('takes a message off one side only, without telling the other', async () => {
      const { service, a, b, auth, say, seen } = await setupChat();
      const message = await say(a, 'hi');
      await service.remove(auth(b), message.id, 'me');
      expect(await seen(b)).toEqual([]);
      expect(await seen(a)).toEqual(['hi']);
      expect(JSON.stringify(await service.list(auth(a)))).not.toContain('hidden');
      expect(await service.hiddenFor(message.id)).toEqual([b.id]);
      // The other can still edit it; it does not come back.
      await service.edit(auth(a), message.id, 'hi again');
      expect(await seen(b)).toEqual([]);
      await expect(service.setReaction(auth(b), message.id, '👍')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('erases for both only what one wrote oneself', async () => {
      const { service, repository, a, b, c, auth, say, seen } = await setupChat();
      const message = await say(a, 'secret');
      for (const other of [b, c])
        await expect(service.remove(auth(other), message.id, 'both')).rejects.toBeInstanceOf(
          ForbiddenException,
        );
      await service.remove(auth(a), message.id, 'both');
      await service.remove(auth(a), message.id, 'both');
      expect(await seen(a)).toEqual([]);
      expect(await seen(b)).toEqual([]);
      expect(JSON.stringify(await repository.findById(message.id))).not.toContain('secret');
      await expect(service.edit(auth(a), message.id, 'back')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });

    it('clears one side or both, up to a moment, and never another couple', async () => {
      const { service, a, b, c, auth, say, seen } = await setupChat();
      await say(c, 'other couple');
      await say(a, 'one');
      const last = await say(b, 'two');
      await new Promise((done) => setTimeout(done, 5));
      await say(b, 'written during the countdown');
      const upTo = last.createdAt.toISOString();
      expect((await service.clear(auth(a), 'me', upTo)).erased).toEqual([]);
      expect(await seen(a)).toEqual(['written during the countdown']);
      expect(await seen(b)).toHaveLength(3);
      expect((await service.clear(auth(b), 'both', upTo)).erased).toHaveLength(2);
      expect(await seen(b)).toEqual(['written during the countdown']);
      expect(await seen(c)).toEqual(['other couple']);
    });

    it('fills pages after a clear, and tells a phone that was away what changed', async () => {
      const { service, a, b, auth, say } = await setupChat();
      const [edited, erased, mine, kept] = [
        await say(a, 'typo'),
        await say(a, 'gone'),
        await say(a, 'off my side'),
        await say(a, 'kept'),
      ];
      const { now, changes } = await service.list(auth(b));
      expect(changes).toBeUndefined();
      const later = new Date(new Date(now).getTime() + 5_001).toISOString();
      jest.useFakeTimers({ now: new Date(later), doNotFake: ['setTimeout', 'nextTick'] });
      try {
        jest.advanceTimersByTime(10);
        await service.edit(auth(a), edited.id, 'fixed');
        await service.remove(auth(a), erased.id, 'both');
        await service.remove(auth(b), mine.id, 'me');
        const forB = (await service.list(auth(b), undefined, undefined, later)).changes!;
        expect(forB.messages.map(({ content }) => content)).toEqual(['fixed']);
        expect(forB.removed.sort()).toEqual([erased.id, mine.id].sort());
        const forA = (await service.list(auth(a), undefined, undefined, later)).changes!;
        expect(forA.removed).toEqual([erased.id]);
        expect(forA.messages.map(({ id }) => id)).not.toContain(kept.id);
      } finally {
        jest.useRealTimers();
      }
    });
  });

  it('tells how far the partner has seen the chat, and never goes back', async () => {
    const { service, a, b, c, auth } = await setup();
    const { message } = await service.send(auth(a), {
      kind: 'chat',
      content: 'hello',
      clientMessageId: 'message-client-seen',
    });
    const at = message.createdAt.toISOString();
    expect((await service.list(auth(a))).seenUpTo).toBeNull();
    expect(await service.markSeen(auth(b), at)).toMatchObject({ upTo: at, isNew: true });
    expect((await service.list(auth(a))).seenUpTo).toBe(at);
    // My own phone being open says nothing about the partner, and another couple hears nothing.
    expect((await service.list(auth(b))).seenUpTo).toBeNull();
    expect((await service.list(auth(c))).seenUpTo).toBeNull();
    expect(await service.markSeen(auth(b), at)).toMatchObject({ isNew: false });
    expect(await service.markSeen(auth(b), '2020-01-01T00:00:00.000Z')).toMatchObject({
      isNew: false,
    });
    expect((await service.list(auth(a))).seenUpTo).toBe(at);
    // Nobody has seen what is not written yet.
    const { upTo } = await service.markSeen(auth(b), '2999-01-01T00:00:00.000Z');
    expect(new Date(upTo).getTime()).toBeLessThanOrEqual(Date.now());
  });

  describe('sealed messages', () => {
    const key = (letter: string) => `${letter.repeat(43)}=`;
    const seal = (from: string, to: string, words = 'c2VhbGVk') =>
      `1.${from}.${to}.${'n'.repeat(32)}.${words}`;
    const write = (sealed: string, id = 'message-client-seal') => ({
      kind: 'chat' as const,
      content: 'must never be kept',
      clientMessageId: id,
      sealed,
    });
    const ready = async () => {
      const all = await setup();
      await all.service.setChatKey(all.auth(all.a), key('A'));
      await all.service.setChatKey(all.auth(all.b), key('B'));
      return all;
    };

    it('tells each their partner’s key only, and when it is a new one', async () => {
      const { service, a, b, c, auth } = await setup();
      expect(await service.chatKeys(auth(a))).toEqual({ mine: null, partner: null });
      expect(await service.setChatKey(auth(a), key('A'))).toMatchObject({ isNew: true });
      expect(await service.setChatKey(auth(a), key('A'))).toMatchObject({ isNew: false });
      expect(await service.chatKeys(auth(b))).toEqual({ mine: null, partner: key('A') });
      expect(await service.chatKeys(auth(c))).toEqual({ mine: null, partner: null });
    });

    it('keeps only the sealed words, and finds or shows nothing of them', async () => {
      const { service, a, b, auth } = await ready();
      const { message } = await service.send(auth(a), write(seal(key('A'), key('B'))));
      expect(message).toMatchObject({ content: SEALED_TEXT, sealed: seal(key('A'), key('B')) });
      const page = await service.list(auth(b));
      expect(JSON.stringify(page)).not.toContain('must never be kept');
      expect(page.messages[0]!.sealed).toBe(message.sealed);
      expect(await service.search(auth(b), 'Update')).toEqual([]);
      await service.remove(auth(a), message.id, 'both');
      expect(JSON.stringify(await service.list(auth(b)))).not.toContain('c2VhbGVk');
    });

    it('refuses one that the partner could not open', async () => {
      const { service, a, b, auth } = await ready();
      await service.setChatKey(auth(b), key('C'));
      const old = service.send(auth(a), write(seal(key('A'), key('B'))));
      await expect(old).rejects.toMatchObject({ status: 409 });
      expect(await service.send(auth(a), write(seal(key('A'), key('C'))))).toMatchObject({
        created: true,
      });
    });

    it('edits sealed words only with sealed words', async () => {
      const { service, a, auth } = await ready();
      const { message } = await service.send(auth(a), write(seal(key('A'), key('B'))));
      await expect(service.edit(auth(a), message.id, 'open words')).rejects.toMatchObject({
        status: 400,
      });
      const next = seal(key('A'), key('B'), 'bmV4dA==');
      expect(await service.edit(auth(a), message.id, 'open words', next)).toMatchObject({
        content: SEALED_TEXT,
        sealed: next,
        editedAt: expect.any(Date),
      });
    });

    it('knows neither the name nor the kind of a sealed file', async () => {
      const { service, a, auth } = await ready();
      const { message } = await service.sendFile(
        auth(a),
        {
          clientMessageId: 'message-client-file',
          type: 'image',
          name: 'us.jpg',
          sealed: seal(key('A'), key('B')),
        },
        { buffer: Buffer.from('closed'), mimetype: 'image/jpeg', size: 6 },
      );
      expect(message).toMatchObject({
        content: SEALED_TEXT,
        attachment: { type: 'file', name: 'sealed', mime: 'application/octet-stream' },
      });
    });
  });
});
