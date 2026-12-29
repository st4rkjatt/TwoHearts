import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { WebSocketGateway } from '@nestjs/websockets';

import { FloodGuard, guardAgainstFloods } from './flood-guard';

@Controller('hello')
class HelloController {
  @Get() hello() {
    return { success: true };
  }
}
@WebSocketGateway()
class HelloGateway {}
@Module({ controllers: [HelloController], providers: [HelloGateway] })
class HelloModule {}

describe('the guard against floods', () => {
  let app: NestExpressApplication | undefined;
  let origin = '';
  const start = async (guard: FloodGuard) => {
    app = await NestFactory.create<NestExpressApplication>(HelloModule, { logger: false });
    app.set('trust proxy', 1);
    guardAgainstFloods(app, guard);
    await app.listen(0, '127.0.0.1');
    origin = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;
  };
  const from = (ip: string, path = '/hello') =>
    fetch(origin + path, { headers: { 'x-forwarded-for': `10.9.8.7, ${ip}` } });
  const connect = (ip: string) => from(ip, '/socket.io/?EIO=4&transport=polling');
  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  it('refuses one address that asks too often, and nobody else', async () => {
    await start(new FloodGuard(5));
    for (let i = 0; i < 5; i++) expect((await from('203.0.113.1')).status).toBe(200);
    const refused = await from('203.0.113.1');
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await refused.json()).toMatchObject({
      success: false,
      error: { message: expect.stringContaining('Too many requests') },
    });
    // An address that does not exist costs the same, and so does opening a live connection.
    expect((await from('203.0.113.1', '/nothing')).status).toBe(429);
    expect((await connect('203.0.113.1')).ok).toBe(false);
    expect((await from('203.0.113.2')).status).toBe(200);
  });

  it('refuses too many live connections at once from one address', async () => {
    await start(new FloodGuard(100, 2));
    const open = [await connect('203.0.113.1'), await connect('203.0.113.1')];
    for (const one of open) expect(one.status).toBe(200);
    expect((await connect('203.0.113.1')).status).toBe(403);
    expect((await connect('203.0.113.2')).status).toBe(200);
    expect((await from('203.0.113.1')).status).toBe(200);
  });

  it('starts counting again every minute, and gives the place of a closed connection back', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-28T10:00:00Z') });
    const guard = new FloodGuard(2, 1);
    expect([guard.lets('a'), guard.lets('a'), guard.lets('a')]).toEqual([true, true, false]);
    jest.advanceTimersByTime(60_000);
    expect(guard.letsConnect('a')).toBe(true);
    const closed = guard.connected('a');
    expect(guard.letsConnect('a')).toBe(false);
    jest.advanceTimersByTime(60_000);
    closed();
    expect(guard.letsConnect('a')).toBe(true);
    jest.useRealTimers();
  });
});
