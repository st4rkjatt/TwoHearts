/**
 * The whole API as a stranger meets it: real HTTP, real sockets, no database.
 * Every new route is covered by itself: it must refuse a missing, wrong or refresh token
 * unless it is listed as public below.
 */
import { randomUUID } from 'node:crypto';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';

import { teamOfThree } from '../admin/team.testing';

// An empty value wins over a local .env, so this can never reach a real database.
process.env.MONGO_URI = '';
process.env.NODE_ENV = 'test';
process.env.AUTH_JWT_SECRET = 'stranger-access-test-secret';
process.env.ALLOWED_ORIGINS = '*';
// Without one the admin addresses do not exist, and nothing would be tested.
process.env.ADMIN_SECRET = 'stranger-access-admin-secret';

const PUBLIC_ROUTES = new Set([
  'post /auth/signup',
  'post /auth/login',
  'post /auth/google',
  'post /auth/refresh',
  'post /auth/forgot-password',
  'post /auth/reset-password',
  'get /health/live',
  'get /health/ready',
  // The privacy policy and how to delete an account: the Play Store links here.
  'get /privacy',
  'get /delete-account',
  // An invite link leads here; the page only opens the app.
  'get /join',
  // The rules, and where the letter for a forgotten password leads.
  'get /terms',
  'get /reset-password',
  // An app that fell over has no login to show. It keeps nothing unless it is switched on.
  'post /diagnostics/crashes',
  // The team's way in, with email, password and code. There is no address that makes an account.
  'post /admin/auth/sign-in',
  // Signed by a per-device secret instead of a login; see NotificationsController.
  'post /notifications/devices/overlay-hug',
]);

type Reply = { status: number; body: Record<string, never> & { data?: never } };
type WireSocket = {
  send(data: string): void;
  close(): void;
  onmessage: ((event: { data: string }) => void) | null;
  onclose: (() => void) | null;
};
const WebSocketClient = (globalThis as unknown as { WebSocket: new (url: string) => WireSocket })
  .WebSocket;

let app: INestApplication;
let origin: string;

async function call(method: string, path: string, token?: string, body?: unknown): Promise<Reply> {
  const response = await fetch(origin + path, {
    method: method.toUpperCase(),
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as never };
}

/** Just enough of the Socket.IO protocol to act as a phone. */
class Phone {
  readonly heard: { event: string; payload: unknown }[] = [];
  private acks = new Map<number, (reply: never) => void>();
  private nextAck = 0;
  private constructor(private readonly wire: WireSocket) {}

  static connect(token?: string): Promise<Phone> {
    return new Promise((resolve, reject) => {
      const wire = new WebSocketClient(
        `${origin.replace('http', 'ws')}/socket.io/?EIO=4&transport=websocket`,
      );
      const phone = new Phone(wire);
      wire.onclose = () => reject(new Error('closed'));
      wire.onmessage = ({ data }) => {
        if (data.startsWith('0')) wire.send(`40${JSON.stringify(token ? { token } : {})}`);
        else if (data === '2') wire.send('3');
        else if (data.startsWith('40')) resolve(phone);
        else if (data.startsWith('44')) {
          reject(new Error(String((JSON.parse(data.slice(2)) as { message: string }).message)));
          wire.close();
        } else phone.receive(data);
      };
    });
  }

  private receive(data: string): void {
    const [, type, ack, json] = /^(42|43)(\d*)(\[.*)$/s.exec(data) ?? [];
    if (!type || !json) return;
    const parts = JSON.parse(json) as [string, unknown];
    if (type === '42') this.heard.push({ event: parts[0], payload: parts[1] });
    else this.acks.get(Number(ack))?.(parts[0] as never);
  }

  ask<T = { ok: boolean }>(event: string, payload: unknown = {}): Promise<T> {
    const id = (this.nextAck += 1);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${event} was never answered`)), 2000);
      this.acks.set(id, (reply) => {
        clearTimeout(timer);
        resolve(reply);
      });
      this.wire.send(`42${id}${JSON.stringify([event, payload])}`);
    });
  }

  send(event: string, payload: unknown = {}): void {
    this.wire.send(`42${JSON.stringify([event, payload])}`);
  }

  events(): string[] {
    return this.heard.map(({ event }) => event);
  }

  close(): void {
    this.wire.close();
  }
}

const feeling = (coupleId: string) => ({
  clientActionId: randomUUID(),
  coupleId,
  feeling: 'missing',
});

type Person = { id: string; name: string; token: string; refresh: string };

async function signUp(name: string): Promise<Person> {
  const { body } = await call('post', '/auth/signup', undefined, {
    email: `${randomUUID()}@example.test`,
    password: `test-${randomUUID()}`,
    displayName: name,
    city: `${name}-city`,
  });
  const data = body.data as unknown as {
    accessToken: string;
    refreshToken: string;
    user: { id: string };
  };
  return { id: data.user.id, name, token: data.accessToken, refresh: data.refreshToken };
}

async function newCode(owner: Person): Promise<string> {
  const { body } = await call('post', '/couples/pairing-code', owner.token, {});
  return (body.data as unknown as { pairingCode: string }).pairingCode;
}

async function pair(owner: Person, joiner: Person): Promise<string> {
  const code = await newCode(owner);
  const { status, body } = await call('post', '/couples/connect', joiner.token, {
    pairingCode: code,
  });
  expect(status).toBe(201);
  return (body.data as unknown as { couple: { id: string } }).couple.id;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
const note = (content: string) => ({
  kind: 'chat',
  content,
  clientMessageId: randomUUID().replace(/-/g, ''),
});
const sketch = (title: string) => ({
  title,
  backgroundColor: '#FFFFFF',
  strokes: [{ points: [{ x: 0.1, y: 0.1 }], color: '#FF0000', width: 3 }],
  clientDrawingId: randomUUID().replace(/-/g, ''),
});
const stroke = (streamId: string) => ({
  streamId,
  strokeIndex: 0,
  stroke: { color: '#FF0000', width: 3, points: [{ x: 0.1, y: 0.1 }] },
});

async function goLive(person: Person, streamId: string): Promise<Phone> {
  const phone = await Phone.connect(person.token);
  await phone.ask('couple:join');
  await phone.ask('drawing:join', { streamId });
  await phone.ask('talk:join');
  return phone;
}

beforeAll(async () => {
  // Loaded only now, after the environment above is in place.
  const { AppModule } = await import('../app.module');
  const { ApiExceptionFilter } = await import('../common/api-exception.filter');
  app = await NestFactory.create(AppModule, { logger: false });
  app.useGlobalFilters(new ApiExceptionFilter());
  app.useGlobalPipes(
    new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }),
  );
  await app.listen(0, '127.0.0.1');
  origin = `http://127.0.0.1:${(app.getHttpServer().address() as { port: number }).port}`;
});
afterAll(() => app.close());

describe('every route', () => {
  type Layer = { route?: { path: string; methods: Record<string, boolean> } };
  const routes = () =>
    (app.getHttpAdapter().getInstance() as { router: { stack: Layer[] } }).router.stack
      .filter((layer) => layer.route)
      .flatMap(({ route }) =>
        Object.keys(route!.methods).map((method) => `${method} ${route!.path}`),
      );
  const refused = async (token?: string) => {
    const open: string[] = [];
    for (const route of routes().filter((item) => !PUBLIC_ROUTES.has(item))) {
      const [method = '', path = ''] = route.split(' ');
      const { status } = await call(
        method,
        path.replace(/:\w+/g, 'some-id'),
        token,
        method === 'get' ? undefined : {},
      );
      if (status !== 401) open.push(`${route} → ${status}`);
    }
    return open;
  };

  it('is known, so this list cannot be empty by accident', () => {
    expect(routes()).toEqual(
      expect.arrayContaining(['get /talk/session', 'get /messages', 'delete /couples/me']),
    );
    expect(routes().length).toBeGreaterThan(20);
  });

  it('refuses a request without a login', async () => {
    expect(await refused()).toEqual([]);
  });

  it('refuses a made-up login', async () => {
    expect(await refused('not.a.token')).toEqual([]);
  });

  it('refuses a refresh token in place of an access token', async () => {
    expect(await refused((await signUp('Refresh')).refresh)).toEqual([]);
  });

  it('refuses someone signed in who asks for the admin addresses', async () => {
    const { token } = await signUp('Curious');
    expect((await call('get', '/admin/overview', token)).status).toBe(401);
    expect((await call('post', '/admin/feedback/search', token, {})).status).toBe(401);
  });

  it('opens to each role of the team what is meant for it, and nothing else', async () => {
    const people = await teamOfThree(app, call);
    const opened = async (token: string) => {
      const open: string[] = [];
      for (const route of routes().filter(
        (item) =>
          item.includes(' /admin/') &&
          !PUBLIC_ROUTES.has(item) &&
          item !== 'post /admin/auth/sign-out',
      )) {
        const [method = '', path = ''] = route.split(' ');
        const { status } = await call(
          method,
          path.replace(/:\w+/g, 'some-id'),
          token,
          method === 'get' ? undefined : {},
        );
        expect(status).not.toBe(401);
        if (status !== 403) open.push(route);
      }
      return open.sort();
    };
    const everybody = [
      'get /admin/active-hours',
      'get /admin/auth/me',
      'get /admin/crashes/:fingerprint',
      'get /admin/growth',
      'get /admin/metrics',
      'get /admin/overview',
      'get /admin/server',
      'get /admin/users/:userId',
      'post /admin/crashes/search',
      'post /admin/deletions/search',
      'post /admin/feedback/search',
      'post /admin/users/search',
    ];
    const moderators = [
      'get /admin/reports/:id',
      'post /admin/feedback/:id/status',
      'post /admin/reports/search',
      'get /admin/users/:userId/places',
      'post /admin/deletions',
      'post /admin/deletions/:userId/switch-off',
      'post /admin/reports/:id/status',
      'post /admin/users/:userId/lift',
      'post /admin/users/:userId/password-letter',
      'post /admin/users/:userId/ban',
      'get /admin/users/:userId/notes',
      'post /admin/users/:userId/notes',
      'delete /admin/users/:userId/notes/:noteId',
      'post /admin/users/:userId/warn',
      'post /admin/users/:userId/suspend',
    ];
    expect(await opened(people.support)).toEqual(everybody);
    expect(await opened(people.moderator)).toEqual(
      [...everybody, ...moderators, 'post /admin/users/:userId/sign-out'].sort(),
    );
    expect(await opened(people.superAdmin)).toEqual(
      [
        ...everybody,
        ...moderators,
        'post /admin/users/:userId/sign-out',
        'delete /admin/team/:id',
        'post /admin/activity/search',
        'get /admin/team',
        'post /admin/deletions/:userId/delete',
        'post /admin/users/export',
        'post /admin/feedback/export',
        'post /admin/news',
        'post /admin/news/search',
        'post /admin/news/:id/step',
        'post /admin/news/:id/take-back',
        'post /admin/news/reminder',
        'get /admin/news/reminder',
        'get /admin/news/sizes',
      ].sort(),
    );
    // An app account is no key to the team, and the other way round.
    expect((await call('get', '/users/me', people.superAdmin)).status).toBe(401);
  });

  it('refuses an expired, foreign or unsigned token', async () => {
    const person = await signUp('Expired');
    const payload = { sub: person.id, email: 'x@example.test', kind: 'access' };
    const own = app.get(JwtService, { strict: false });
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    for (const token of [
      await own.signAsync(payload, { expiresIn: -1 }),
      await new JwtService({ secret: 'another-secret' }).signAsync(payload, { expiresIn: 900 }),
      `${part({ alg: 'none', typ: 'JWT' })}.${part(payload)}.`,
    ]) {
      expect((await call('get', '/talk/session', token)).status).toBe(401);
      await expect(Phone.connect(token)).rejects.toThrow('Unauthorized');
    }
  });
});

describe('sockets', () => {
  it('keeps stroke repairs and undo inside the joined pair, and ends them on unpair', async () => {
    const [a, b, c, d] = await Promise.all(['Asha', 'Bina', 'Chetan', 'Dev'].map(signUp));
    await pair(a!, b!);
    await pair(c!, d!);
    const left = await Phone.connect(a!.token);
    const right = await Phone.connect(b!.token);
    const other = await Phone.connect(c!.token);
    try {
      const join = (phone: Phone, streamId: string) =>
        phone.ask('drawing:join', { streamId, protocol: 2 });
      await join(other, 'other');
      await join(left, 'left');
      expect(await join(right, 'right')).toMatchObject({
        ok: true,
        partnerOnline: true,
        canPatch: true,
      });
      const first = { streamId: 'left', strokeIndex: 0 };
      const second = { streamId: 'right', strokeIndex: 0 };
      await left.ask('drawing:stroke:start', stroke('left'));
      await left.ask('drawing:stroke:append', {
        ...first,
        sequence: 1,
        offset: 1,
        points: [{ x: 0.22, y: 0.36 }],
      });
      await left.ask('drawing:stroke:end', { ...first, pointCount: 2 });
      await right.ask('drawing:sync', second);
      await left.ask('drawing:stroke:remove', first);
      await settle();
      expect(right.events().filter((event) => event.startsWith('drawing:live:'))).toEqual([
        'drawing:live:start',
        'drawing:live:append',
        'drawing:live:end',
        'drawing:live:remove',
      ]);
      expect(left.heard).toContainEqual({
        event: 'drawing:sync-request',
        payload: { requesterUserId: b!.id, requesterStreamId: 'right', strokeIndex: 0 },
      });
      expect(other.events()).not.toContain('drawing:sync-request');
      expect(other.events().some((event) => event.startsWith('drawing:live:'))).toBe(false);
      await call('delete', '/couples/me', a!.token);
      expect(await left.ask('drawing:stroke:remove', first)).toEqual({ ok: false });
      expect(await right.ask('drawing:sync', second)).toEqual({ ok: false });
    } finally {
      [left, right, other].forEach((phone) => phone.close());
    }
  });

  it('do not open without a login, or with a refresh token', async () => {
    await expect(Phone.connect()).rejects.toThrow('Unauthorized');
    const person = await signUp('Socket');
    await expect(Phone.connect(person.refresh)).rejects.toThrow('Unauthorized');
  });
});

describe('a stranger from another couple', () => {
  let aman: Person;
  let priya: Person;
  let ravi: Person;
  let coupleId: string;
  let phones: [Phone, Phone];
  let ravisPhone: Phone;

  beforeAll(async () => {
    [aman, priya, ravi] = [await signUp('Aman'), await signUp('Priya'), await signUp('Ravi')];
    coupleId = await pair(aman, priya);
    await pair(ravi, await signUp('Meera'));
    phones = [await goLive(aman, 'aman-stream'), await goLive(priya, 'priya-stream')];
    ravisPhone = await goLive(ravi, 'ravi-stream');
  });
  afterAll(() => [...phones, ravisPhone].forEach((phone) => phone.close()));

  it('only ever gets their own Talk session, whatever they ask for', async () => {
    for (const path of [
      '/talk/session',
      `/talk/session?coupleId=${coupleId}`,
      `/talk/session?userId=${aman.id}`,
    ]) {
      const { status, body } = await call('get', path, ravi.token);
      expect(status).toBe(200);
      expect(JSON.stringify(body)).not.toContain(coupleId);
      expect(JSON.stringify(body)).not.toContain(aman.id);
    }
    for (const path of [`/talk/session/${coupleId}`, `/talk/${coupleId}`]) {
      expect((await call('get', path, ravi.token)).status).toBe(404);
    }
  });

  it('cannot read or touch messages', async () => {
    const sent = await call('post', '/messages', aman.token, note('only for Priya'));
    const id = (sent.body.data as unknown as { message: { id: string } }).message.id;
    const list = await call('get', `/messages?coupleId=${coupleId}`, ravi.token);
    expect(JSON.stringify(list.body)).not.toContain('only for Priya');
    const reaction = await call('patch', `/messages/${id}/reaction`, ravi.token, { emoji: '❤️' });
    expect(reaction.status).toBe(403);
    const forged = await call('post', '/messages', ravi.token, {
      ...note('forged'),
      coupleId,
    });
    // Naming a couple can only refuse a message, never move it there.
    expect(forged.status).toBe(403);
    for (const { token } of [aman, priya, ravi]) {
      const chat = await call('get', '/messages', token);
      expect(JSON.stringify(chat.body)).not.toContain('forged');
    }
  });

  it('cannot read or touch drawings', async () => {
    const made = await call('post', '/drawings', aman.token, sketch('Only for Priya'));
    const id = (made.body.data as unknown as { drawing: { id: string } }).drawing.id;
    expect(JSON.stringify((await call('get', '/drawings', ravi.token)).body)).not.toContain(id);
    for (const action of ['delivered', 'opened', 'dismissed']) {
      expect((await call('post', `/drawings/${id}/${action}`, ravi.token, {})).status).toBe(403);
    }
    expect((await call('delete', `/drawings/${id}`, ravi.token)).status).toBe(403);
    expect(JSON.stringify((await call('get', '/drawings', priya.token)).body)).toContain(id);
  });

  it('cannot read or mark notifications', async () => {
    const mine = await call('get', '/notifications', priya.token);
    const [first] = (mine.body.data as unknown as { notifications: { id: string }[] })
      .notifications;
    const before = await call('get', '/notifications/unread-count', priya.token);
    await call('patch', `/notifications/${first?.id}/read`, ravi.token, {});
    await call('post', '/notifications/read-all', ravi.token, {});
    expect(await call('get', '/notifications/unread-count', priya.token)).toEqual(before);
    expect(JSON.stringify((await call('get', '/notifications', ravi.token)).body)).not.toContain(
      String(first?.id),
    );
  });

  it.each(['id', 'coupleId', 'lastSeenAt', 'passwordHash', 'email', 'refreshTokenHash'])(
    'cannot set %s on their own profile',
    async (field) => {
      const { status } = await call('patch', '/users/me', ravi.token, { [field]: coupleId });
      expect(status).toBe(400);
    },
  );

  it('hears nothing of the couple, even after asking for their rooms by name', async () => {
    const own = await ravisPhone.ask<{ coupleId: string }>('couple:join', { coupleId });
    expect(own.coupleId).not.toBe(coupleId);
    await ravisPhone.ask('drawing:join', { streamId: 'ravi-stream', coupleId });
    const talk = await ravisPhone.ask<{ coupleId: string }>('talk:join', { coupleId });
    expect(talk.coupleId).not.toBe(coupleId);
    for (const event of ['join', 'subscribe', 'room:join', 'joinRoom']) {
      for (const room of [`couple:${coupleId}`, `couple:${coupleId}:drawing`, `user:${priya.id}`])
        ravisPhone.send(event, { room, rooms: [room], coupleId });
    }
    await settle();
    ravisPhone.heard.length = 0;
    phones[1].heard.length = 0;

    await call('post', '/messages', aman.token, note('quiet'));
    await call('post', '/drawings', aman.token, sketch('Quiet'));
    await call('post', '/couples/me/interactions', aman.token, { kind: 'flower' });
    await call('patch', '/users/me/mood', aman.token, { mood: 'missing', shareMood: true });
    await phones[0].ask('drawing:stroke:start', stroke('aman-stream'));
    await phones[0].ask('talk:leave');
    await phones[0].ask('talk:join');
    expect(await phones[0].ask('talk:feeling:set', feeling(coupleId))).toMatchObject({ ok: true });
    expect(await phones[0].ask('talk:flower:send', feeling(coupleId))).toMatchObject({ ok: true });
    await settle();

    expect(ravisPhone.heard).toEqual([]);
    // The partner did hear all of it, so the silence above means something.
    expect(phones[1].events()).toEqual(
      expect.arrayContaining([
        'message:created',
        'drawing:created',
        'couple:interaction',
        'mood:updated',
        'drawing:live:start',
        'talk:presence',
        'talk:state',
        'notification:created',
      ]),
    );
  });

  it('cannot make the couple hear anything', async () => {
    phones.forEach((phone) => (phone.heard.length = 0));
    await ravisPhone.ask('drawing:stroke:start', { ...stroke('priya-stream'), coupleId });
    await ravisPhone.ask('drawing:leave', { streamId: 'priya-stream', coupleId });
    await ravisPhone.ask('talk:leave', { coupleId });
    expect(await ravisPhone.ask('talk:feeling:set', feeling(coupleId))).toEqual({
      ok: false,
      code: 'WRONG_COUPLE',
    });
    for (const event of [
      'talk:flower:send',
      'talk:flower:pickup',
      'talk:visit:knock',
      'talk:visit:respond',
      'talk:visit:cancel',
      'talk:visit:leave',
    ]) {
      const ask = {
        ...feeling(coupleId),
        flowerId: randomUUID(),
        visitId: randomUUID(),
        answer: 'accept',
      };
      expect(await ravisPhone.ask(event, ask)).toEqual({ ok: false, code: 'WRONG_COUPLE' });
    }
    for (const event of ['talk:presence', 'talk:state', 'couple:unpaired', 'message:created']) {
      ravisPhone.send(event, { coupleId, userId: aman.id, state: 'offline' });
    }
    await settle();
    expect(phones.flatMap((phone) => phone.heard)).toEqual([]);
  });

  it('cannot end the connection', async () => {
    const other = await signUp('Lone');
    expect((await call('delete', '/couples/me', other.token)).status).toBe(404);
    expect((await call('delete', `/couples/${coupleId}`, ravi.token)).status).toBe(404);
    expect((await call('get', '/talk/session', priya.token)).status).toBe(200);
  });
});

describe('someone without a partner', () => {
  it.each([
    ['who never made a code', async () => undefined],
    ['whose code nobody has used yet', newCode],
  ])('%s gets nothing that belongs to two', async (_label, prepare) => {
    const lone = await signUp('Lone');
    await prepare(lone);
    for (const path of ['/talk/session', '/messages', '/drawings', '/drawings/analytics']) {
      expect((await call('get', path, lone.token)).status).toBe(403);
    }
    const phone = await Phone.connect(lone.token);
    expect(await phone.ask('talk:join')).toEqual({ ok: false, code: 'NOT_CONNECTED' });
    expect(await phone.ask('talk:feeling:set', feeling('any-couple'))).toEqual({
      ok: false,
      code: 'NOT_CONNECTED',
    });
    expect((await phone.ask('couple:join')).ok).toBe(false);
    expect((await phone.ask('drawing:join', { streamId: 'x' })).ok).toBe(false);
    phone.close();
  });
});

describe('a former partner', () => {
  it('is shut out at once, on every door, and stays out', async () => {
    const [aman, priya] = [await signUp('Aman'), await signUp('Priya')];
    const coupleId = await pair(aman, priya);
    const sent = await call('post', '/messages', priya.token, note('before'));
    const id = (sent.body.data as unknown as { message: { id: string } }).message.id;
    const exPhone = await goLive(aman, 'ex');
    const herPhone = await goLive(priya, 'her');
    await call('delete', '/couples/me', priya.token);
    await settle();

    for (const path of ['/talk/session', '/messages', '/drawings']) {
      expect((await call('get', path, aman.token)).status).toBe(403);
    }
    expect(
      (await call('patch', `/messages/${id}/reaction`, aman.token, { emoji: '❤️' })).status,
    ).toBe(403);
    expect(
      (await call('post', '/couples/me/interactions', aman.token, { kind: 'hug' })).status,
    ).toBe(403);

    // News of the old couple that was already on its way must reach nobody.
    exPhone.heard.length = 0;
    herPhone.heard.length = 0;
    const { MessagesGateway } = await import('../messages/messages.gateway');
    const gateway = app.get(MessagesGateway, { strict: false });
    gateway.broadcastCreated(coupleId, { content: 'late' } as never);
    gateway.broadcastDrawing(coupleId, {});
    gateway.broadcastMoodUpdate(coupleId, {} as never);
    await settle();
    expect([...exPhone.heard, ...herPhone.heard]).toEqual([]);

    await pair(priya, await signUp('Anika'));
    await herPhone.ask('couple:join');
    await herPhone.ask('talk:join');
    exPhone.heard.length = 0;
    herPhone.heard.length = 0;
    await call('post', '/messages', priya.token, note('after'));
    await exPhone.ask('drawing:stroke:start', stroke('ex'));
    await exPhone.ask('talk:leave');
    expect((await exPhone.ask('talk:feeling:set', feeling(coupleId))).ok).toBe(false);
    expect((await exPhone.ask('talk:flower:send', feeling(coupleId))).ok).toBe(false);
    expect((await herPhone.ask('talk:flower:send', feeling(coupleId))).ok).toBe(false);
    expect((await exPhone.ask('talk:visit:knock', feeling(coupleId))).ok).toBe(false);
    expect((await herPhone.ask('talk:visit:knock', feeling(coupleId))).ok).toBe(false);
    expect((await herPhone.ask('talk:feeling:set', feeling(coupleId))).ok).toBe(false);
    await settle();
    expect(exPhone.heard).toEqual([]);
    expect(herPhone.events()).toEqual(['message:created']);
    exPhone.close();
    herPhone.close();
  });
});

describe('pairing codes', () => {
  it('work once, and never for their owner or a third person', async () => {
    const [owner, partner, third] = [
      await signUp('Owner'),
      await signUp('Partner'),
      await signUp('Third'),
    ];
    const code = await newCode(owner);
    const use = (person: Person) =>
      call('post', '/couples/connect', person.token, { pairingCode: code });
    expect((await use(owner)).status).toBe(400);
    expect((await use(partner)).status).toBe(201);
    expect((await use(third)).status).toBe(409);
  });

  it('connect only one of several people who use the same code at once', async () => {
    const owner = await signUp('Owner');
    const code = await newCode(owner);
    const crowd = await Promise.all(Array.from({ length: 8 }, () => signUp('Crowd')));
    // Everyone finds the code unused before anyone has finished, as on a busy server.
    const { COUPLES_REPOSITORY } = await import('../couples/couples.repository');
    const repository = app.get<{ findByPairingCodeHash(hash: string): Promise<unknown> }>(
      COUPLES_REPOSITORY,
      { strict: false },
    );
    const find = repository.findByPairingCodeHash.bind(repository);
    const slow = jest
      .spyOn(repository, 'findByPairingCodeHash')
      .mockImplementation(async (hash) => {
        const found = await find(hash);
        await settle();
        return found;
      });
    const replies = await Promise.all(
      crowd.map(({ token }) => call('post', '/couples/connect', token, { pairingCode: code })),
    );
    slow.mockRestore();
    expect(replies.filter(({ status }) => status === 201)).toHaveLength(1);
    const opened = await Promise.all(crowd.map(({ token }) => call('get', '/talk/session', token)));
    expect(opened.filter(({ status }) => status === 200)).toHaveLength(1);
  });

  it('cannot be found by guessing', async () => {
    const [owner, guesser] = [await signUp('Owner'), await signUp('Guesser')];
    const code = await newCode(owner);
    const wrong = code === '000000' ? '000001' : '000000';
    const statuses: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      const reply = await call('post', '/couples/connect', guesser.token, { pairingCode: wrong });
      statuses.push(reply.status);
    }
    expect(statuses).toEqual([...Array(10).fill(400), 429, 429]);
    // Even the right code is too late now, so a lucky guess gains nothing.
    const right = await call('post', '/couples/connect', guesser.token, { pairingCode: code });
    expect(right.status).toBe(429);
    // Someone else is not held up by the guesser.
    const partner = await signUp('Partner');
    const joined = await call('post', '/couples/connect', partner.token, { pairingCode: code });
    expect(joined.status).toBe(201);
  });
});
