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
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createConnection, Types } from 'mongoose';

import { teamOfThree } from '../admin/team.testing';
import { perIndiaDay } from '../common/india-days';

// The driver loads `os` with a dynamic import(), which Jest cannot do. It hides that error and says nothing
// about itself, and the database then refuses it. Only here: a server that runs by itself can do it.
jest.mock('mongodb/lib/runtime_adapters', () => ({
  resolveRuntimeAdapters: async () => ({ os: jest.requireActual('node:os') }),
}));

const server = process.env.TEST_MONGO_URI ?? '';
const local = /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(server);
const database = `feelmii_test_${randomUUID().slice(0, 8)}`;
const uri = `${server.replace(/\/$/, '')}/${database}`;
const letters = mkdtempSync(join(tmpdir(), 'feelmii-letters-'));

type Person = { id: string; token: string; refresh: string; email: string };
type Reply = { status: number; data: never; message?: string };

let app: INestApplication;
let origin: string;

const call = async (
  method: string,
  path: string,
  who?: Person | string,
  body?: unknown,
  from: Record<string, string> = {},
) => {
  const token = typeof who === 'string' ? who : who?.token;
  const response = await fetch(origin + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...from,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = (await response.json().catch(() => ({}))) as {
    data?: never;
    error?: { message: string };
  };
  return { status: response.status, data: json.data, message: json.error?.message } as Reply;
};
type Wire = {
  send(data: string): void;
  close(): void;
  onmessage: ((event: { data: string }) => void) | null;
};
/** A phone with the app on its screen: just enough of the Socket.IO protocol to be connected. */
const openApp = ({ token }: Person): Promise<Wire> =>
  new Promise((resolve) => {
    const { WebSocket } = globalThis as unknown as { WebSocket: new (url: string) => Wire };
    const url = `${origin.replace('http', 'ws')}/socket.io/?EIO=4&transport=websocket`;
    const wire = new WebSocket(url);
    wire.onmessage = ({ data }) => {
      if (data.startsWith('0')) wire.send(`40${JSON.stringify({ token })}`);
      else if (data === '2') wire.send('3');
      else if (data.startsWith('40')) resolve(wire);
    };
  });
type Listed = {
  items: Array<Record<string, unknown> & { id: string }>;
  next?: string;
  total?: number;
};
const list = async (name: string, query: object = {}, who = admin) => {
  const { status, data } = await call('POST', `/admin/${name}/search`, who, query);
  expect(status).toBe(200);
  return data as Listed;
};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let admin: string;
let support: string;

async function signUp(name: string, from?: Record<string, string>): Promise<Person> {
  const email = `${name.toLowerCase()}-${randomUUID().slice(0, 6)}@example.test`;
  const account = {
    email,
    password: 'SyntheticPass123!',
    displayName: name,
    city: 'Delhi',
    acceptedTerms: '2026-12-27',
  };
  const { status, data } = await call('POST', '/auth/signup', undefined, account, from);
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
      ADMIN_SECRET: 'real-database-admin-secret-1234',
      MAIL_SINK_DIR: letters,
      PASSWORD_RESET_BASE_URL: 'http://127.0.0.1',
      CRASH_REPORTS: 'on',
      SIGN_IN_PLACES: 'on',
      PRODUCT_METRICS: 'on',
      EXPERIMENTS: 'door-hug,daily-question,our-week',
      GOOGLE_APPLICATION_CREDENTIALS: '',
    });
    const { AppModule } = await import('../app.module');
    const { ApiExceptionFilter } = await import('../common/api-exception.filter');
    app = await NestFactory.create<NestExpressApplication>(AppModule, { logger: ['error'] });
    (app as NestExpressApplication).set('trust proxy', 1);
    app.use((await import('../common/server-pulse')).serverPulse.watch);
    (await import('../common/flood-guard')).guardAgainstFloods(app as NestExpressApplication);
    app.useGlobalFilters(new ApiExceptionFilter());
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }),
    );
    await app.listen(0, '127.0.0.1');
    origin = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;
    ({ superAdmin: admin, support } = await teamOfThree(app, call));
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
    expect(five.notifications[0]).toMatchObject({ kind: 'chat', count: 5, targetRoute: '/talk' });
    // Those stored before the chat moved into Talk lead there too.
    const connection = await createConnection(uri).asPromise();
    const older = await connection
      .db!.collection('app_notifications')
      .updateMany({ kind: 'chat' }, { $set: { targetRoute: '/chat' } });
    await connection.close();
    expect(older.modifiedCount).toBe(5);
    expect((await inbox(aarav)).notifications[0]).toMatchObject({ targetRoute: '/talk' });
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
    expect(metrics).toMatchObject({ on: true, invites: { counted: 0 } });
  });

  it('counts new accounts and couples by the day in India, out of the index alone', async () => {
    const connection = await createConnection(uri).asPromise();
    const [users, couples] = ['users', 'couples'].map((name) => connection.db!.collection(name));
    const today = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
    const growth = async () =>
      ((await call('GET', '/admin/growth', support)).data as { days: Day[] }).days;
    type Day = { day: string; people: number; couples: number };
    const before = await growth();
    expect(before).toHaveLength(30);
    expect(before.at(-1)!.day).toBe(today());

    // The last second of one day there and the first of the next, and one that is too long ago.
    const midnight = Date.parse(`${before[10]!.day}T00:00:00+05:30`);
    const times = [midnight - 1000, midnight, midnight + 1000, midnight - 40 * 86400e3];
    const made = times.map((time, index) => ({
      _id: Types.ObjectId.createFromTime(time / 1000),
      email: `day${index}@example.test`,
    }));
    await users!.insertMany(made);
    const pairs = times.map((time, index) => ({
      userIds: [`day-a${index}`, `day-b${index}`],
      status: 'unpaired',
      connectedAt: new Date(time),
    }));
    await couples!.insertMany(pairs);
    const after = await growth();
    const more = after.map((one, index) => [
      one.people - before[index]!.people,
      one.couples - before[index]!.couples,
    ]);
    expect(more[9]).toEqual([1, 1]);
    expect(more[10]).toEqual([2, 2]);
    expect(more.flat().reduce((sum, count) => sum + count, 0)).toBe(6);
    const plan = JSON.stringify(
      await users!
        .aggregate([{ $match: { _id: { $gte: made[0]!._id } } }, perIndiaDay({ $toDate: '$_id' })])
        .explain(),
    );
    expect(plan).toContain('IXSCAN');
    expect(plan).not.toContain('"FETCH"');
    await users!.deleteMany({ _id: { $in: made.map(({ _id }) => _id) } });
    await couples!.deleteMany({ userIds: /^day-/ });
    await connection.close();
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
    const { items } = await list('reports', { status: 'open' });
    expect(items).toHaveLength(1);
    const step = await call('POST', `/admin/reports/${items[0]!.id}/status`, admin, {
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
    const crashes = await list('crashes', {
      text: 'mainactivity.kt',
      source: 'native',
      total: true,
    });
    expect(crashes).toMatchObject({ total: 1, versions: ['1.0.0'], items: [{ count: 2 }] });
    expect(crashes.items[0]).not.toHaveProperty('stack');
    const { crash: opened } = (
      await call('GET', `/admin/crashes/${crashes.items[0]!.fingerprint}`, support)
    ).data as { crash: object };
    expect(opened).toMatchObject({ count: 2, message: 'for [email]', stack: expect.any(String) });
    expect((await list('crashes', { source: 'unity' })).items).toEqual([]);

    const [priya, aarav] = [await signUp('Priya'), await signUp('Aarav')];
    await pair(priya, aarav);
    const words = { clientFeedbackId: randomUUID(), kind: 'idea', text: 'More rooms please' };
    // The phone was not sure and sent it again.
    const sent = [
      await call('POST', '/feedback', aarav, words),
      await call('POST', '/feedback', aarav, words),
    ];
    expect(sent.map(({ status }) => status)).toEqual([200, 200]);
    expect((await list('feedback', { text: 'more rooms' })).items).toHaveLength(1);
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

    for (const to of ['notes', 'warn']) {
      const about = await call('POST', `/admin/users/${aarav.id}/${to}`, admin, { text: 'Seen' });
      expect(about.status).toBeLessThan(300);
    }
    const { AccountEraser } = await import('../account-deletion/account-eraser');
    await app.get(AccountEraser, { strict: false }).erase(aarav.id);
    const connection = await createConnection(uri).asPromise();
    const left2: string[] = [];
    for (const { name } of await connection.db!.listCollections().toArray()) {
      const rows = await connection.db!.collection(name).find().toArray();
      if (rows.some((row) => JSON.stringify(row).includes(aarav.id))) left2.push(name);
    }
    await connection.close();
    // That the team did something stays written down, but no longer about whom by name.
    expect(left2.sort()).toEqual(['admin_activity']);
    const deeds = await list('activity', { about: 'people' });
    expect(deeds.items).toMatchObject([
      { action: 'user-warned', userName: 'Deleted account' },
      { action: 'note-added', userName: 'Deleted account' },
    ]);
    expect((await call('GET', '/users/me', priya)).status).toBe(200);
  });

  it('lets the team find, suspend and let back in, and shows nothing private', async () => {
    const [kavya, rohan] = [await signUp('Kavya'), await signUp('Rohan')];
    await pair(kavya, rohan);
    await write(kavya, 'words between the two');
    const search = (body: object) => list('users', body, support);
    // Signs that mean something in a pattern are only letters here.
    expect((await search({ text: 'KAVY' })).items).toMatchObject([
      { id: kavya.id, state: 'active', partner: { id: rohan.id, name: 'Rohan' } },
    ]);
    expect((await search({ text: '.*' })).items).toEqual([]);
    expect((await search({ text: rohan.email })).items).toHaveLength(1);
    expect((await search({ text: rohan.id })).items).toHaveLength(1);

    const path = `/admin/users/${rohan.id}`;
    expect((await call('POST', `${path}/suspend`, support, { reason: 'no' })).status).toBe(403);
    const suspended = await call('POST', `${path}/suspend`, admin, {
      reason: 'Threats, report 1',
      days: 7,
    });
    expect(suspended.data).toMatchObject({
      person: { state: 'suspended', suspension: { reason: 'Threats, report 1' } },
    });
    expect((await search({ state: 'suspended' })).items.map(({ id }) => id)).toEqual([rohan.id]);
    const login = () =>
      call('POST', '/auth/login', undefined, {
        email: rohan.email,
        password: 'SyntheticPass123!',
      });
    expect(await login()).toMatchObject({
      status: 403,
      message: expect.stringMatching(
        /^This account is suspended until \d+ \w+ \d{4}\. .* write to \S+@\S+ from/,
      ),
    });
    expect(
      (await call('POST', '/auth/refresh', undefined, { refreshToken: rohan.refresh })).status,
    ).toBe(401);
    expect((await call('POST', `${path}/lift`, admin)).data).toMatchObject({
      person: { state: 'active' },
    });
    expect((await login()).status).toBeLessThan(300);

    const one = JSON.stringify((await call('GET', path, admin)).data);
    for (const secret of ['words between', 'passwordHash', 'Delhi', 'mood', 'refresh']) {
      expect(one).not.toContain(secret);
    }
    const both = [
      { action: 'suspension-lifted', userName: 'Rohan' },
      { action: 'user-suspended', userName: 'Rohan', detail: '1 week' },
    ];
    expect((await list('activity')).items.slice(0, 2)).toMatchObject(both);
    expect(await list('activity', { text: 'rohan', days: 1, total: true })).toMatchObject({
      total: 2,
      items: both,
    });
    const deeds = await list('activity', { text: 'owner', about: 'people' });
    expect(deeds.items.slice(0, 2)).toMatchObject(both);
    expect((await list('activity', { text: 'rohan', about: 'team' })).items).toEqual([]);
    expect((await call('POST', '/admin/activity/search', support, {})).status).toBe(403);
  });

  it('bans for good, tells the person where to write, and lets them back in', async () => {
    const zoya = await signUp('Zoya');
    const path = `/admin/users/${zoya.id}`;
    const post = (what: string, body: object, who = admin) =>
      call('POST', `${path}/${what}`, who, body);
    const reason = 'Made-up threats';
    const listed = async (state: string) =>
      (await list('users', { state, text: 'zoya' })).items.map((one) => one.state);
    // Forgetting for how long must never become a ban.
    for (const days of [undefined, 0, 1, 365]) {
      expect((await post('suspend', { reason, days })).status).toBe(400);
    }
    expect((await post('ban', {})).status).toBe(400);
    expect((await post('ban', { reason }, support)).status).toBe(403);

    expect((await post('suspend', { reason, days: 30 })).data).toMatchObject({
      person: { state: 'suspended', suspendedUntil: expect.any(String) },
    });
    expect([await listed('suspended'), await listed('banned')]).toEqual([['suspended'], []]);
    const banned = (await post('ban', { reason })).data as { person: object };
    expect(banned.person).toMatchObject({ state: 'banned', suspension: { reason } });
    expect(banned.person).not.toHaveProperty('suspendedUntil');
    expect([await listed('suspended'), await listed('banned')]).toEqual([[], ['banned']]);
    const login = () =>
      call('POST', '/auth/login', undefined, { email: zoya.email, password: 'SyntheticPass123!' });
    expect(await login()).toMatchObject({
      status: 403,
      message: expect.stringMatching(/^This account is banned for good\. .* write to \S+@\S+ from/),
    });
    expect((await list('activity', { text: 'zoya' })).items).toMatchObject([
      { action: 'user-banned' },
      { action: 'user-suspended', detail: '1 month' },
    ]);
    expect((await post('lift', {})).data).toMatchObject({ person: { state: 'active' } });
    expect((await login()).status).toBeLessThan(300);
  });

  it('blocks an address that guesses the way into the admin, also with many tries at once', async () => {
    const guess = async (ip: string) =>
      (
        await fetch(`${origin}/admin/auth/sign-in`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
          body: JSON.stringify({ email: 'owner@example.test', password: 'guess', code: '000000' }),
        })
      ).status;
    const bad = '198.51.100.66';
    const answers = await Promise.all(Array.from({ length: 12 }, () => guess(bad)));
    expect(answers.filter((status) => status === 401)).toHaveLength(5);
    expect(answers.filter((status) => status === 429)).toHaveLength(7);
    expect(await guess(bad)).toBe(429);
    expect(await guess('198.51.100.67')).toBe(401);
    const { items } = await list('activity', { about: 'door' });
    expect(items.filter(({ action }) => action === 'sign-in-refused')).toHaveLength(6);
    expect(items.filter(({ action }) => action === 'sign-in-blocked')).toMatchObject([
      { by: 'Server', detail: `${bad} for 15 minutes` },
    ]);
  });

  it('finds the accounts of one phone and address, for who may act only, and forgets them', async () => {
    const phone = randomUUID();
    const from = (last: number) => ({
      'x-forwarded-for': `203.0.113.${last}`,
      'x-feelmii-phone': phone,
      'x-feelmii-build': 'samsung SM-S928B, Android 16, app 1.0.3+4',
    });
    const fakes = [];
    for (let i = 1; i <= 3; i++) fakes.push(await signUp(`Fake${i}`, from(i)));
    const [first, second, third] = fakes as [Person, Person, Person];
    const refused = await call(
      'POST',
      '/auth/signup',
      undefined,
      { email: 'fourth@example.test', password: 'SyntheticPass123!' },
      from(4),
    );
    expect(refused.status).toBe(429);

    const path = `/admin/users/${first.id}/places`;
    expect((await call('GET', path, support)).status).toBe(403);
    expect((await call('GET', path, admin)).data).toMatchObject({
      on: true,
      places: [{ ip: '203.0.113.1', phone: phone.slice(0, 8), joined: true }],
      samePhone: { total: 2, people: [{ name: 'Fake3', state: 'active' }, { name: 'Fake2' }] },
      sameAddress: 0,
    });
    const ids = async (query: object, who?: string) =>
      (await list('users', query, who)).items.map(({ id }) => id);
    expect(await ids({ text: '203.0.113.2' })).toEqual([second.id]);
    expect(await ids({ text: '203.0.113.2' }, support)).toEqual([]);
    expect(await ids({ phone: 'shared' })).toEqual([third.id, second.id, first.id]);
    expect(await ids({ phone: 'shared', text: 'fake2' })).toEqual([second.id]);
    expect(await ids({ phone: 'shared', text: '203.0.113.3' })).toEqual([third.id]);
    expect((await call('POST', '/admin/users/search', support, { phone: 'shared' })).status).toBe(
      403,
    );

    const { AccountEraser } = await import('../account-deletion/account-eraser');
    await app.get(AccountEraser, { strict: false }).erase(second.id);
    expect(await ids({ phone: 'shared' })).toEqual([]);
    expect(await ids({ text: '203.0.113.2' })).toEqual([]);
  });

  /** Every page of a list after each other, and how many there are by its own count. */
  async function allPages(name: string, query: object) {
    const { items, ...first } = await list(name, { ...query, total: true });
    const pages = [items.length];
    for (let next = first.next; next;) {
      if (pages.length > 9) throw new Error('It never ends');
      const page = await list(name, { ...query, before: next });
      expect(page).not.toHaveProperty('total');
      items.push(...page.items);
      pages.push(page.items.length);
      next = page.next;
    }
    return { items, pages, total: first.total };
  }

  it('goes through the people page after page without leaving one out', async () => {
    for (let i = 0; i < 27; i++) await signUp(`Page${i}`);
    const { items, pages, total } = await allPages('users', { text: 'page', joined: 1 });
    expect({ pages, total }).toEqual({ pages: [25, 2], total: 27 });
    expect(items.map(({ name }) => name)).toEqual(
      Array.from({ length: 27 }, (_, i) => `Page${26 - i}`),
    );
    expect((await list('users', { text: 'page', active: 7 })).items).toEqual([]);
    expect((await list('users', { text: 'page', active: 'away' })).items).toHaveLength(25);
    for (const wrong of [
      { joined: 2 },
      { state: 'x' },
      { text: '' },
      { limit: 500 },
      { before: 'x' },
    ]) {
      expect((await call('POST', '/admin/users/search', admin, wrong)).status).toBe(400);
    }
  }, 30_000);

  it('shows urgent reports first over all pages, and closed ones with the newest first', async () => {
    const [asha, vikram] = [await signUp('Asha'), await signUp('Vikram')];
    await pair(asha, vikram);
    const connection = await createConnection(uri).asPromise();
    const reports = connection.db!.collection('safety_reports');
    const report = (index: number, category: string, status: string) => ({
      reporterUserId: asha.id,
      reportedUserId: vikram.id,
      clientReportId: `synthetic-${status}-${index}`.padEnd(16, '0'),
      category,
      status,
      messages: [],
      history: [],
      createdAt: new Date(),
    });
    for (const status of ['open', 'resolved']) {
      // 30 urgent ones: the first page ends among them, and the second goes on into the others.
      for (let i = 0; i < 60; i++) {
        await reports.insertOne(report(i, ['spam', 'minor', 'other', 'threat'][i % 4]!, status));
      }
    }
    await connection.close();
    const open = await allPages('reports', { status: 'open' });
    expect({ pages: open.pages, total: open.total }).toEqual({ pages: [25, 25, 10], total: 60 });
    expect(new Set(open.items.map(({ id }) => id)).size).toBe(60);
    const urgent = open.items.map(({ category }) => category === 'minor' || category === 'threat');
    expect(urgent.indexOf(false)).toBe(30);
    expect(urgent.lastIndexOf(true)).toBe(29);
    for (const part of [open.items.slice(0, 30), open.items.slice(30)]) {
      expect(part.map(({ id }) => id)).toEqual(part.map(({ id }) => id).sort());
    }
    expect((await allPages('reports', { status: 'open', category: 'spam' })).items).toHaveLength(
      15,
    );
    expect((await allPages('reports', { status: 'open', text: 'vikr' })).total).toBe(60);
    expect((await list('reports', { status: 'open', text: 'nobody' })).items).toEqual([]);

    const closed = await allPages('reports', { status: 'resolved', text: 'asha' });
    const ids = closed.items.map(({ id }) => id);
    expect(ids).toHaveLength(60);
    expect(ids).toEqual([...ids].sort().reverse());
    expect(closed.items[0]).toMatchObject({
      reporterName: 'Asha',
      reportedName: 'Vikram',
      messageCount: 0,
      hasDetails: false,
    });
  }, 30_000);

  it('goes through crashes that came equally often without leaving one out', async () => {
    const connection = await createConnection(uri).asPromise();
    await connection.db!.collection('crash_reports').insertMany(
      Array.from({ length: 60 }, (_, i) => ({
        fingerprint: i.toString(16).padStart(64, 'a'),
        source: 'js',
        appVersion: '9.9.9',
        name: `Equal${i}`,
        message: '',
        stack: 'at Equal',
        count: i % 2,
        firstAt: new Date(),
        lastAt: new Date(Date.now() - (i % 3) * 1000),
      })),
    );
    await connection.close();
    for (const order of ['count', 'lastAt']) {
      const { items, pages } = await allPages('crashes', { appVersion: '9.9.9', order });
      expect(pages).toEqual([25, 25, 10]);
      expect(new Set(items.map(({ name }) => name)).size).toBe(60);
      const values = items.map((one) => +new Date(one[order] as string | number));
      expect(values).toEqual([...values].sort((a, b) => b - a));
    }
  });

  it('takes feedback from the app and moves it on, with who did it', async () => {
    const meera = await signUp('Meera');
    const send = (body: object) => call('POST', '/feedback', meera, body);
    const problem = { clientFeedbackId: randomUUID(), kind: 'problem', text: '  It fell over ' };
    expect((await send({ ...problem, appVersion: '1.0.3+4', system: 'Android 36' })).status).toBe(
      200,
    );
    expect((await send({ ...problem, clientFeedbackId: randomUUID(), text: ' a ' })).status).toBe(
      400,
    );
    expect((await call('POST', '/feedback', undefined, problem)).status).toBe(401);
    const unread = async () =>
      ((await call('GET', '/admin/overview', support)).data as { feedback: { unread: number } })
        .feedback.unread;
    const before = await unread();

    const found = await list('feedback', { text: 'meera', status: 'new', total: true }, support);
    expect(found).toMatchObject({
      total: 1,
      items: [{ kind: 'problem', text: 'It fell over', userName: 'Meera', appVersion: '1.0.3+4' }],
    });
    expect((await list('feedback', { text: 'FELL over', kind: 'problem' })).items).toHaveLength(1);
    expect((await list('feedback', { text: 'fell over', kind: 'idea' })).items).toEqual([]);

    const path = `/admin/feedback/${found.items[0]!.id}/status`;
    expect((await call('POST', path, support, { status: 'done' })).status).toBe(403);
    expect((await call('POST', path, admin, { status: 'done' })).data).toMatchObject({
      feedback: { status: 'done', userName: 'Meera' },
    });
    expect(await unread()).toBe(before - 1);
    expect((await list('activity', { about: 'feedback' })).items[0]).toMatchObject({
      action: 'feedback-moved',
      userName: 'Meera',
      detail: 'done',
    });
  });

  it('counts who has the app open, in this hour and now, without writing down who', async () => {
    const [tara, dev] = [await signUp('Tara'), await signUp('Devika')];
    const phones = await Promise.all([tara, tara, dev].map(openApp));
    await pause(300);
    type Hours = { now: number; hours: Array<{ people?: number }>; countedSince?: string };
    const day = (await call('GET', '/admin/active-hours', support)).data as Hours;
    expect(day.now).toBe(2);
    expect(day.hours).toHaveLength(24);
    expect(day.hours[23]!.people).toBeGreaterThanOrEqual(2);
    // Nothing was counted before this database was made, which is not the same as nobody.
    expect(day.hours[20]).not.toHaveProperty('people');
    expect(day.countedSince).toEqual(expect.any(String));
    phones.forEach((phone) => phone.close());
    const connection = await createConnection(uri).asPromise();
    const kept = await connection.db!.collection('active_hours').find().toArray();
    await connection.close();
    expect(kept.reduce((sum, { people }) => sum + people, 0)).toBeGreaterThanOrEqual(2);
    for (const row of kept)
      expect(Object.keys(row).sort()).toEqual(['__v', '_id', 'hour', 'people']);
  });

  it('warns somebody once, keeps notes about them, and shows both to who may act only', async () => {
    const lena = await signUp('Lena');
    const path = `/admin/users/${lena.id}`;
    const text = 'Please stop sending the same link.';
    for (const [method, to] of [
      ['GET', 'notes'],
      ['POST', 'notes'],
      ['POST', 'warn'],
    ] as const) {
      const body = method === 'POST' ? { text } : undefined;
      expect((await call(method, `${path}/${to}`, support, body)).status).toBe(403);
    }
    const note = await call('POST', `${path}/notes`, admin, { text: 'Wrote to us by email.' });
    const { notes } = note.data as { notes: Array<{ id: string }> };
    const warned = await call('POST', `${path}/warn`, admin, { text });
    expect(warned.data).toMatchObject({
      notes: [
        { kind: 'warning', text, by: 'Owner', read: false },
        { kind: 'note', text: 'Wrote to us by email.' },
      ],
    });
    const warnings = async () =>
      ((await call('GET', '/notifications/warnings', lena)).data as { warnings: Row[] }).warnings;
    expect(await warnings()).toMatchObject([{ kind: 'warning', body: text }]);
    const [{ id }] = (await warnings()) as [Row];
    expect((await call('PATCH', `/notifications/${id}/read`, lena)).status).toBe(200);
    expect(await warnings()).toEqual([]);
    expect((await call('GET', `${path}/notes`, admin)).data).toMatchObject({
      notes: [{ kind: 'warning', read: true }, { kind: 'note' }],
    });
    // A note can go again. That somebody was warned stays written down.
    const [{ id: warningId }] = (warned.data as { notes: Array<{ id: string }> }).notes as [Row];
    expect((await call('DELETE', `${path}/notes/${warningId}`, admin)).status).toBe(404);
    const left = await call('DELETE', `${path}/notes/${notes[0]!.id}`, admin);
    expect(left.data).toMatchObject({ notes: [{ kind: 'warning' }] });
    expect((await list('activity', { text: 'lena' })).items.map(({ action }) => action)).toEqual([
      'note-removed',
      'user-warned',
      'note-added',
    ]);
    await call('POST', `${path}/ban`, admin, { reason: 'Went on with it' });
    expect((await call('POST', `${path}/warn`, admin, { text })).status).toBe(409);
  });

  it('sends news to everybody or to couples, and takes it back', async () => {
    const [mira, neel, ojas] = [await signUp('Mira'), await signUp('Neel'), await signUp('Ojas')];
    await pair(mira, neel);
    const wire = await openApp(mira);
    const heard: string[] = [];
    wire.onmessage = ({ data }) => void heard.push(data);
    const kinds = async (who: Person) => (await inbox(who)).notifications.map(({ kind }) => kind);
    const send = async (audience: string) => {
      const input = { title: 'New rooms', text: 'A rooftop is here.', audience };
      const begun = await call('POST', '/admin/news', admin, input);
      let { news } = begun.data as { news: { id: string; state: string; reached: number } };
      for (let step = 0; news.state === 'sending' && step < 50; step++) {
        ({ news } = (await call('POST', `/admin/news/${news.id}/step`, admin)).data as {
          news: typeof news;
        });
      }
      expect(news.state).toBe('sent');
      return news;
    };
    for (const path of ['/admin/news', '/admin/news/search', '/admin/news/reminder']) {
      expect((await call('POST', path, support, {})).status).toBe(403);
    }
    const toCouples = await send('paired');
    expect(await kinds(mira)).toContain('news');
    expect(await kinds(ojas)).not.toContain('news');
    expect(heard.some((data) => data.includes('notification:created'))).toBe(true);
    wire.close();
    const toAll = await send('everyone');
    expect(toAll.reached).toBeGreaterThan(toCouples.reached);
    expect(await kinds(ojas)).toEqual(['news']);
    expect((await call('POST', `/admin/news/${toAll.id}/take-back`, admin)).status).toBe(200);
    expect(await kinds(ojas)).toEqual([]);
    expect(await list('news', { total: true })).toMatchObject({
      total: 2,
      items: [
        { id: toAll.id, state: 'taken-back' },
        { id: toCouples.id, state: 'sent' },
      ],
    });
  });

  it('reminds who is alone, in the evening and once a day, and only when it is on', async () => {
    const { PartnerReminder } = await import('../admin/partner-reminder');
    const reminder = app.get(PartnerReminder, { strict: false });
    const [pia, ravi, sia] = [await signUp('Pia'), await signUp('Ravi'), await signUp('Sia')];
    await pair(ravi, sia);
    expect((await call('DELETE', '/couples/me', ravi)).status).toBeLessThan(300);
    const evening = (days: number) => {
      const day = new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
      return new Date(`${day}T14:00:00Z`);
    };
    expect(await reminder.look(evening(2))).toBeUndefined();
    expect((await call('POST', '/admin/news/reminder', admin, { on: true })).data).toMatchObject({
      on: true,
      changedBy: 'Owner',
    });
    const both = await Promise.all([reminder.look(evening(2)), reminder.look(evening(2))]);
    expect(both.filter((count) => count === undefined)).toHaveLength(1);
    expect(await reminder.look(evening(3))).toBe(0);
    expect(await reminder.look(evening(9))).toBeGreaterThan(0);
    const nudges = async (who: Person) =>
      (await inbox(who)).notifications.filter(({ kind }) => kind === 'nudge').length;
    expect([await nudges(pia), await nudges(ravi), await nudges(sia)]).toEqual([2, 0, 0]);
    await call('POST', '/admin/news/reminder', admin, { on: false });
    expect(await reminder.look(evening(10))).toBeUndefined();
  });

  it('gives all rows of a search for a file, to a super admin only, and says how it runs', async () => {
    expect((await call('POST', '/admin/users/export', support, {})).status).toBe(403);
    const { items, total } = await list('users', { text: 'example.test', total: true });
    expect(total).toBeGreaterThan(items.length);
    const file = (await call('POST', '/admin/users/export', admin, { text: 'example.test' }))
      .data as Listed;
    expect(new Set(file.items.map(({ id }) => id)).size).toBe(total);
    expect(file.next).toBeUndefined();
    expect((await call('POST', '/admin/feedback/export', admin, {})).status).toBe(200);
    expect((await list('activity', { days: 1 })).items.slice(0, 2)).toMatchObject([
      { action: 'exported', detail: 'feedback' },
      { action: 'exported', detail: 'people' },
    ]);
    const server = (await call('GET', '/admin/server', support)).data;
    expect(server).toMatchObject({
      database: { status: 'connected', pingMs: expect.any(Number), sizeMb: expect.any(Number) },
      memory: { usedMb: expect.any(Number) },
      parts: { push: false, letters: true, crashReports: true, signInPlaces: true },
    });
    const { lastHour } = server as { lastHour: { requests: number; errors: number } };
    expect(lastHour.requests).toBeGreaterThan(50);
  });

  it('switches off and deletes who asked, only with the right email, and counts it down', async () => {
    const dev = await signUp('Dev');
    const add = await call('POST', '/admin/deletions', admin, { email: dev.email.toUpperCase() });
    expect(add.data).toMatchObject({ request: { status: 'requested', email: dev.email } });
    const overview = async () =>
      (await call('GET', '/admin/overview', support)).data as unknown as Record<string, object>;
    expect(await overview()).toMatchObject({
      deletions: {
        toSwitchOff: { count: 1, nextDeadline: expect.any(String) },
        toDelete: { count: 0 },
      },
    });
    expect(await overview()).not.toHaveProperty('reports');
    const path = `/admin/deletions/${dev.id}`;
    expect((await call('POST', `${path}/switch-off`, admin)).data).toMatchObject({
      request: { status: 'deactivated' },
    });
    expect((await call('POST', `${path}/delete`, admin, { email: 'x@example.test' })).message).toBe(
      'This is not the email of the account',
    );
    const early = await call('POST', `${path}/delete`, admin, { email: dev.email });
    expect(early).toMatchObject({ status: 409, message: expect.stringContaining('15 minutes') });

    const connection = await createConnection(uri).asPromise();
    await connection
      .db!.collection('accountDeletionRequests')
      .updateOne({ userId: dev.id }, { $set: { deactivatedAt: new Date(Date.now() - 16 * 60e3) } });
    const done = await call('POST', `${path}/delete`, admin, { email: dev.email });
    expect(done.data).toMatchObject({ request: { status: 'deleted' } });
    // Of the whole account only that it was asked and done, and an id in the log.
    for (const { name } of await connection.db!.listCollections().toArray()) {
      expect(JSON.stringify(await connection.db!.collection(name).find().toArray())).not.toContain(
        dev.email,
      );
    }
    await connection.close();
    expect((await list('activity', { about: 'deletions' })).items[0]).toMatchObject({
      action: 'account-erased',
      userName: 'Deleted account',
    });
  });
});
