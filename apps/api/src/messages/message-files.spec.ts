import { Module, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { AddressInfo } from 'node:net';

import { JwtAccessGuard } from '../auth/auth.guard';
import { CouplesService } from '../couples/couples.service';
import { NotificationsService } from '../notifications/notifications.service';
import { CHAT_KEYS, InMemoryChatKeys } from './chat-keys';
import { InMemoryMessageFiles, MESSAGE_FILES } from './message-files';
import { MessageRateLimiter } from './message-rate-limiter';
import { MessagesController } from './messages.controller';
import { MessagesGateway } from './messages.gateway';
import { InMemoryMessagesRepository, MESSAGES_REPOSITORY } from './messages.repository';
import { MAX_FILE_BYTES, MessagesService } from './messages.service';

const COUPLE: Record<string, string> = { a: 'ab', b: 'ab', c: 'cd' };
const files = new InMemoryMessageFiles();
const gateway = {
  broadcastCreated: jest.fn(),
  broadcastRemoved: jest.fn(),
  broadcastBurst: jest.fn(),
};

@Module({
  controllers: [MessagesController],
  providers: [
    MessagesService,
    { provide: MessageRateLimiter, useFactory: () => new MessageRateLimiter() },
    { provide: MESSAGE_FILES, useValue: files },
    { provide: CHAT_KEYS, useClass: InMemoryChatKeys },
    { provide: MESSAGES_REPOSITORY, useClass: InMemoryMessagesRepository },
    { provide: MessagesGateway, useValue: gateway },
    { provide: NotificationsService, useValue: {} },
    { provide: JwtService, useValue: {} },
    {
      provide: CouplesService,
      useValue: {
        getMyCouple: async ({ id }: { id: string }) => ({
          id: COUPLE[id],
          status: 'connected',
          memberCount: 2,
        }),
      },
    },
  ],
})
class TestModule {}

describe('voice notes, pictures and files', () => {
  let base: string;
  let close: () => Promise<void>;
  let made = 0;
  beforeAll(async () => {
    jest
      .spyOn(JwtAccessGuard.prototype, 'canActivate')
      .mockImplementation(async function (context) {
        const request = context.switchToHttp().getRequest();
        request.user = { id: request.headers['x-user'], email: '' };
        return true;
      });
    const app = await NestFactory.create(TestModule, { logger: false });
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }),
    );
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/messages`;
    close = () => app.close();
  });
  afterAll(() => close());

  const send = (
    fields: Record<string, string>,
    data: string | Uint8Array<ArrayBuffer>,
    mime: string,
  ) => {
    const form = new FormData();
    for (const [key, value] of Object.entries({
      clientMessageId: `message-file-client-${(made += 1)}`,
      ...fields,
    }))
      form.append(key, value);
    form.append('file', new Blob([data], { type: mime }), 'upload');
    return fetch(`${base}/file`, { method: 'POST', body: form, headers: { 'x-user': 'a' } });
  };
  const get = (path: string, user: string, method = 'GET') =>
    fetch(`${base}${path}`, { method, headers: { 'x-user': user } });

  it('sends a voice note to the couple only', async () => {
    const response = await send({ type: 'voice', seconds: '7' }, 'sound', 'audio/mp4');
    const { message } = (await response.json()).data;
    expect(message).toMatchObject({
      content: '🎤 Voice message',
      attachment: { type: 'voice', mime: 'audio/mp4', size: 5, seconds: 7 },
    });
    expect(gateway.broadcastCreated).toHaveBeenCalledTimes(1);
    const heard = await get(`/${message.id}/file`, 'b');
    expect(await heard.text()).toBe('sound');
    expect(heard.headers.get('content-type')).toContain('audio/mp4');
    expect((await get(`/${message.id}/file`, 'c')).status).toBe(403);
    // Its label is not words of theirs to change.
    const edit = await fetch(`${base}/${message.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ content: 'x' }),
      headers: { 'x-user': 'a', 'content-type': 'application/json' },
    });
    expect(edit.status).toBe(400);
    // Off my side: not for me any more, still for the other.
    await get(`/${message.id}?scope=me`, 'b', 'DELETE');
    expect((await get(`/${message.id}/file`, 'b')).status).toBe(404);
    expect((await get(`/${message.id}/file`, 'a')).status).toBe(200);
    // For both: the file itself is gone too.
    await get(`/${message.id}?scope=both`, 'a', 'DELETE');
    expect((await get(`/${message.id}/file`, 'a')).status).toBe(404);
    expect(files.open(message.attachment.fileId)).toBeUndefined();
  });

  it('never serves a file as a page, and keeps paths out of its name', async () => {
    const response = await send(
      { type: 'file', name: '../a/बिल.html' },
      '<script>1</script>',
      'text/html',
    );
    const { message } = (await response.json()).data;
    expect(message.content).toBe('📎 .. a बिल.html');
    const file = await get(`/${message.id}/file`, 'b');
    expect(file.headers.get('content-type')).toContain('application/octet-stream');
    expect(file.headers.get('content-disposition')).toMatch(/^attachment/);
  });

  it('keeps one message when it is sent again, and refuses what is empty or too large', async () => {
    const twice = { type: 'image', clientMessageId: 'the-same-client-id' };
    const [first, again] = [
      await send(twice, 'x', 'image/png'),
      await send(twice, 'x', 'image/png'),
    ];
    expect((await first.json()).data.message.id).toBe((await again.json()).data.message.id);
    expect((await send({ type: 'image' }, '', 'image/png')).status).toBe(400);
    const large = new Uint8Array(MAX_FILE_BYTES + 1);
    expect((await send({ type: 'file' }, large, 'application/zip')).status).toBe(413);
    expect((await send({ type: 'virus' }, 'x', 'image/png')).status).toBe(400);
  });

  it('finds words as they are written, in one’s own chat only', async () => {
    const say = (content: string) =>
      fetch(base, {
        method: 'POST',
        body: JSON.stringify({
          kind: 'chat',
          content,
          clientMessageId: `message-find-client-${(made += 1)}`,
        }),
        headers: { 'x-user': 'a', 'content-type': 'application/json' },
      });
    await say('Chai (garam)');
    await say('no match');
    const find = async (words: string, user: string) =>
      (await (await get(`/search?q=${encodeURIComponent(words)}`, user)).json()).data.messages.map(
        (m: { content: string }) => m.content,
      );
    expect(await find('chai (', 'b')).toEqual(['Chai (garam)']);
    expect(await find('.*', 'b')).toEqual([]);
    expect(await find('chai', 'c')).toEqual([]);
    expect((await get('/search?q=a', 'a')).status).toBe(400);
  });

  it('plays a tapped emoji on both phones', async () => {
    const response = await send({ type: 'image' }, 'x', 'image/png');
    const { id } = (await response.json()).data.message;
    expect((await get(`/${id}/burst`, 'c', 'POST')).status).toBe(403);
    expect((await get(`/${id}/burst`, 'b', 'POST')).status).toBe(200);
    expect(gateway.broadcastBurst).toHaveBeenCalledWith({ coupleId: 'ab', id, userId: 'b' });
  });
});
