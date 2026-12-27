/**
 * The new flows through real HTTP, a real socket and a real MongoDB, with made-up people in a database of
 * its own that is dropped afterwards. Only runs when asked, and only on this computer:
 *   TEST_MONGO_URI=mongodb://127.0.0.1:27017 npx jest real-database
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { createConnection } from 'mongoose';

const server = process.env.TEST_MONGO_URI ?? '';
const local = /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(server);
const database = `feelmii_test_${randomUUID().slice(0, 8)}`;
const uri = `${server.replace(/\/$/, '')}/${database}`;
const letters = mkdtempSync(join(tmpdir(), 'feelmii-letters-'));

type Person = { id: string; token: string; refresh: string; email: string };
type Reply = { status: number; data: never; message?: string };

let app: INestApplication;
let origin: string;

const call = async (method: string, path: string, who?: Person | string, body?: unknown) => {
  const token = typeof who === 'string' ? who : who?.token;
  const response = await fetch(origin + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = (await response.json().catch(() => ({}))) as {
    data?: never;
    error?: { message: string };
  };
  return { status: response.status, data: json.data, message: json.error?.message } as Reply;
};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const admin = 'real-database-admin-secret-1234';

async function signUp(name: string): Promise<Person> {
  const email = `${name.toLowerCase()}-${randomUUID().slice(0, 6)}@example.test`;
  const { status, data } = await call('POST', '/auth/signup', undefined, {
    email,
    password: 'SyntheticPass123!',
    displayName: name,
    city: 'Delhi',
    acceptedTerms: '2026-12-27',
  });
  expect(status).toBe(201);
  const reply = data as { user: { id: string }; accessToken: string; refreshToken: string };
  return { id: reply.user.id, token: reply.accessToken, refresh: reply.refreshToken, email };
}

async function pair(owner: Person, joiner: Person): Promise<string> {
  const invite = (await call('POST', '/couples/invites', owner)).data as { inviteCode: string };
  const asked = await call('POST', '/couples/invites/request', joiner, { code: invite.inviteCode });
  expect(asked.status).toBeLessThan(300);
  const done = await call('POST', '/couples/invites/approve', owner, {
    requesterUserId: joiner.id,
  });
  expect(done.status).toBeLessThan(300);
  return ((await call('GET', '/couples/me', owner)).data as { couple: { id: string } }).couple.id;
}

const write = (from: Person, content: string) =>
  call('POST', '/messages', from, {
    kind: 'chat',
    content,
    clientMessageId: randomUUID(),
  });
type Row = { id: string; kind: string; count?: number; readAt?: string; createdAt: string };
const inbox = async (who: Person) =>
  (await call('GET', '/notifications?grouped=1', who)).data as {
    notifications: Row[];
    unreadCount: number;
  };

(local ? describe : describe.skip)('with a real database', () => {
  beforeAll(async () => {
    Object.assign(process.env, {
      NODE_ENV: 'test',
      MONGO_URI: uri,
      AUTH_JWT_SECRET: 'real-database-test-secret',
      PAIRING_CODE_SECRET: 'real-database-pairing-secret-123',
      ALLOWED_ORIGINS: '*',
      ADMIN_SECRET: admin,
      MAIL_SINK_DIR: letters,
      PASSWORD_RESET_BASE_URL: 'http://127.0.0.1',
      CRASH_REPORTS: 'on',
      PRODUCT_METRICS: 'on',
      EXPERIMENTS: 'door-hug,daily-question,our-week',
      GOOGLE_APPLICATION_CREDENTIALS: '',
    });
    const { AppModule } = await import('../app.module');
    const { ApiExceptionFilter } = await import('../common/api-exception.filter');
    app = await NestFactory.create(AppModule, { logger: ['error'] });
    app.useGlobalFilters(new ApiExceptionFilter());
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }),
    );
    await app.listen(0, '127.0.0.1');
    origin = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    const connection = await createConnection(uri).asPromise();
    await connection.dropDatabase();
    await connection.close();
    rmSync(letters, { recursive: true, force: true });
  });

  it('pairs, groups the chat, and clears only what was read', async () => {
    const [priya, aarav] = [await signUp('Priya'), await signUp('Aarav')];
    const invite = (await call('POST', '/couples/invites', priya)).data as Record<string, string>;
    const minutes = (key: string) => Math.round((Date.parse(invite[key]!) - Date.now()) / 60_000);
    expect([minutes('expiresAt'), minutes('codeExpiresAt'), minutes('linkExpiresAt')]).toEqual([
      15, 15, 1440,
    ]);
    const asked = await call('POST', '/couples/invites/request', aarav, {
      token: invite.inviteToken,
      source: 'link',
    });
    expect(asked.status).toBeLessThan(300);
    expect((await inbox(priya)).unreadCount).toBe(1);
    await call('POST', '/couples/invites/approve', priya, { requesterUserId: aarav.id });
    const settled = await inbox(priya);
    expect(settled.notifications.some(({ kind, readAt }) => kind === 'pairing' && !readAt)).toBe(
      false,
    );
    await call('POST', '/notifications/read-all', aarav);

    let last = '';
    for (let i = 1; i <= 5; i += 1) {
      const { data } = await write(priya, `made-up ${i}`);
      last = (data as { message: { createdAt: string } }).message.createdAt;
    }
    const five = await inbox(aarav);
    expect(five.notifications[0]).toMatchObject({ kind: 'chat', count: 5 });
    await pause(5);
    await write(priya, 'made-up 6');
    expect((await call('POST', '/messages/seen', aarav, { upTo: last })).status).toBe(200);
    const after = await inbox(aarav);
    expect(after.unreadCount).toBe(1);
    expect(after.notifications.filter(({ kind }) => kind === 'chat')).toMatchObject([
      { count: 1 },
      { count: 5, readAt: expect.any(String) },
    ]);
    const metrics = (await call('GET', '/admin/metrics', admin)).data;
    expect(metrics).toMatchObject({ invites: { counted: 0 } });
  });

  it('blocks everywhere, reports once, and lets the two meet again after an unblock', async () => {
    const [priya, aarav] = [await signUp('Priya'), await signUp('Aarav')];
    await pair(priya, aarav);
    const sent = (await write(aarav, 'made-up words')).data as { message: { id: string } };
    const report = {
      userId: aarav.id,
      clientReportId: randomUUID(),
      category: 'harassment',
      messages: [{ id: sent.message.id, text: 'made-up words' }],
    };
    const [one, two] = await Promise.all([
      call('POST', '/safety/reports', priya, report),
      call('POST', '/safety/reports', priya, report),
    ]);
    expect(one.data).toEqual(two.data);
    expect((await call('POST', '/safety/blocks', priya, { userId: aarav.id })).data).toEqual({
      blocked: true,
      disconnected: true,
    });
    expect((await write(aarav, 'still here')).status).toBe(403);
    const { inviteCode: code } = (await call('POST', '/couples/invites', aarav)).data as {
      inviteCode: string;
    };
    // Word for word what a code that never existed gets.
    const blocked = await call('POST', '/couples/invites/request', priya, { code });
    expect(blocked).toEqual(
      await call('POST', '/couples/invites/request', priya, { code: 'ABCDEFGH' }),
    );
    expect(blocked.status).toBe(400);
    const reports = (await call('GET', '/admin/reports?status=open', admin)).data as {
      reports: Array<{ id: string }>;
    };
    expect(reports.reports).toHaveLength(1);
    const step = await call('POST', `/admin/reports/${reports.reports[0]!.id}/status`, admin, {
      status: 'resolved',
    });
    expect(step.status).toBeLessThan(300);
    expect((await call('DELETE', `/safety/blocks/${aarav.id}`, priya)).status).toBe(200);
    expect(await pair(priya, aarav)).toBeTruthy();
    // A new connection is a new space: nothing of the old one is in it.
    const chat = (await call('GET', '/messages?kind=chat', priya)).data as { messages: unknown[] };
    expect(chat.messages).toHaveLength(0);
  });

  it('resets a password once, out of a letter, and ends every session', async () => {
    const meera = await signUp('Meera');
    const ask = (email: string) => call('POST', '/auth/forgot-password', undefined, { email });
    const [known, unknown] = [await ask(meera.email), await ask('nobody@example.test')];
    expect(known).toEqual(unknown);
    await pause(150);
    const files = readdirSync(letters);
    expect(files).toHaveLength(1);
    const letter = JSON.parse(readFileSync(join(letters, files[0]!), 'utf8')) as {
      to: string;
      text: string;
    };
    expect(letter.to).toBe(meera.email);
    const token = /#t=([\w-]+)/.exec(letter.text)![1]!;
    const page = await fetch(`${origin}/reset-password`);
    expect(page.headers.get('referrer-policy')).toBe('no-referrer');
    expect(page.headers.get('cache-control')).toContain('no-store');
    expect(await page.text()).toContain('Choose a new password');

    const reset = (newPassword: string) =>
      call('POST', '/auth/reset-password', undefined, { token, newPassword });
    const both = await Promise.all([reset('FirstPhone12345!'), reset('SecondPhone12345!')]);
    expect(both.map(({ status }) => status).sort()).toEqual([200, 401]);
    const kept = both[0]!.status === 200 ? 'FirstPhone12345!' : 'SecondPhone12345!';
    const login = (password: string) =>
      call('POST', '/auth/login', undefined, { email: meera.email, password });
    expect((await login('SyntheticPass123!')).status).toBe(401);
    expect((await login(kept)).status).toBeLessThan(300);
    const refreshed = await call('POST', '/auth/refresh', undefined, {
      refreshToken: meera.refresh,
    });
    expect(refreshed.status).toBe(401);
    expect((await reset('ThirdTime123456!')).status).toBe(401);
  });

  it('keeps crash reports, hugs and answers, and nothing of them after the account is erased', async () => {
    const crash = {
      source: 'native',
      appVersion: '1.0.0',
      name: 'java.lang.IllegalStateException',
      message: 'for priya@example.test',
      stack: 'at com.feelmii.app.MainActivity.onCreate(MainActivity.kt:10)',
    };
    await call('POST', '/diagnostics/crashes', undefined, crash);
    await call('POST', '/diagnostics/crashes', undefined, crash);
    const { crashes } = (await call('GET', '/admin/crashes', admin)).data as {
      crashes: Array<{ count: number; message: string }>;
    };
    expect(crashes).toMatchObject([{ count: 2, message: 'for [email]' }]);

    const [priya, aarav] = [await signUp('Priya'), await signUp('Aarav')];
    await pair(priya, aarav);
    const left = await Promise.all(
      [1, 2].map(() =>
        call('POST', '/experiments/door-hug', priya, { clientActionId: randomUUID() }),
      ),
    );
    expect(left.map(({ status }) => status)).toEqual([200, 200]);
    const { forMe } = (await call('GET', '/experiments/door-hug', aarav)).data as {
      forMe: { id: string };
    };
    const phones = await Promise.all(
      [1, 2].map(() =>
        call('POST', `/experiments/door-hug/${forMe.id}/answer`, aarav, { accept: true }),
      ),
    );
    expect(phones.filter(({ data }) => (data as { play: boolean }).play)).toHaveLength(1);

    const day = new Date().toISOString().slice(0, 10);
    const question = `/experiments/daily-question/${day}`;
    await call('PUT', question, aarav, { answer: 'only for the other' });
    expect(JSON.stringify((await call('GET', question, priya)).data)).not.toContain('only for');
    const mine = await call('PUT', question, priya, { answer: 'mine' });
    expect(JSON.stringify(mine.data)).toContain('only for the other');
    expect((await call('GET', `/experiments/our-week/${day}`, priya)).data).toMatchObject({
      hugs: 1,
      empty: false,
    });

    const { AccountEraser } = await import('../account-deletion/account-eraser');
    await app.get(AccountEraser, { strict: false }).erase(aarav.id);
    const connection = await createConnection(uri).asPromise();
    const left2: string[] = [];
    for (const { name } of await connection.db!.listCollections().toArray()) {
      const rows = await connection.db!.collection(name).find().toArray();
      if (rows.some((row) => JSON.stringify(row).includes(aarav.id))) left2.push(name);
    }
    await connection.close();
    expect(left2.sort()).toEqual([]);
    expect((await call('GET', '/users/me', priya)).status).toBe(200);
  });
});
