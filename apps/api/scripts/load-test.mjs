#!/usr/bin/env node
// Many made-up couples at once against a server on this computer, with a database of its own that is
// dropped afterwards. It refuses any address that is not this computer.
//   npm run build --workspace @twohearts/api && node apps/api/scripts/load-test.mjs [couples=200] [minutes=1]
// Needs MongoDB on 127.0.0.1:27017 (or LOAD_MONGO_URI). Prints one JSON report.
/* global WebSocket, clearTimeout, console, performance, setTimeout */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import mongoose from 'mongoose';

const couples = Number(process.argv[2] ?? 200);
const minutes = Number(process.argv[3] ?? 1);
const mongo = (process.env.LOAD_MONGO_URI ?? 'mongodb://127.0.0.1:27017').replace(/\/$/, '');
if (!/^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(mongo))
  throw new Error('Only a database on this computer');
const uri = `${mongo}/feelmii_load_${randomUUID().slice(0, 8)}`;
const port = 3900 + Math.floor(Math.random() * 90);
const origin = `http://127.0.0.1:${port}`;
const api = join(dirname(fileURLToPath(import.meta.url)), '..');

const server = spawn(process.execPath, ['dist/apps/api/src/main.js'], {
  cwd: api,
  env: {
    PATH: process.env.PATH,
    NODE_ENV: 'development',
    PORT: String(port),
    MONGO_URI: uri,
    AUTH_JWT_SECRET: 'load-test-secret-load-test-secret',
    PAIRING_CODE_SECRET: 'load-test-pairing-secret-load-test',
    ALLOWED_ORIGINS: '*',
  },
  stdio: ['ignore', 'ignore', 'pipe'],
});
let complaints = '';
server.stderr.on('data', (chunk) => (complaints = (complaints + chunk).slice(-4000)));

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const times = {};
const failures = {};
async function timed(name, work) {
  const from = performance.now();
  try {
    return await work();
  } catch (error) {
    const key = `${name}: ${String(error.message).slice(0, 80)}`;
    failures[key] = (failures[key] ?? 0) + 1;
  } finally {
    (times[name] ??= []).push(performance.now() - from);
  }
}
// Everybody calls from this computer; without an address of their own they would share one limit.
const address = (n) => `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`;
async function call(method, path, { token, body, ip } = {}) {
  const response = await fetch(origin + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(ip ? { 'x-forwarded-for': ip } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${response.status} ${json.error?.message ?? ''}`);
  return json.data;
}

/** Just enough of the Socket.IO protocol to act as a phone. */
function connect(token) {
  return new Promise((resolve, reject) => {
    const wire = new WebSocket(
      `${origin.replace('http', 'ws')}/socket.io/?EIO=4&transport=websocket`,
    );
    const waiting = new Map();
    let next = 0;
    const phone = {
      heard: () => undefined,
      ask: (event, payload) =>
        new Promise((done, fail) => {
          const id = (next += 1);
          const timer = setTimeout(() => fail(new Error('no answer in 10 s')), 10_000);
          waiting.set(id, (reply) => (clearTimeout(timer), waiting.delete(id), done(reply)));
          wire.send(`42${id}${JSON.stringify([event, payload])}`);
        }),
      close: () => wire.close(),
    };
    wire.onerror = () => reject(new Error('socket failed'));
    wire.onmessage = ({ data }) => {
      if (data.startsWith('0')) wire.send(`40${JSON.stringify({ token })}`);
      else if (data === '2') wire.send('3');
      else if (data.startsWith('40')) resolve(phone);
      else {
        const [, type, ack, json] = /^(42|43)(\d*)(\[.*)$/s.exec(data) ?? [];
        if (type === '42') phone.heard(...JSON.parse(json));
        else if (type === '43') waiting.get(Number(ack))?.(JSON.parse(json)[0]);
      }
    };
  });
}

async function inGroups(items, size, work) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (queue.length) await work(queue.shift());
    }),
  );
}

try {
  for (let i = 0; ; i += 1) {
    if (
      await fetch(`${origin}/health/ready`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    if (i > 100) throw new Error(`The server did not start\n${complaints}`);
    await pause(200);
  }
  const pairs = [];
  await inGroups(
    Array.from({ length: couples }, (_, i) => i),
    20,
    async (n) => {
      const two = [];
      for (const side of [0, 1]) {
        const ip = address(n * 2 + side + 1);
        const made = await timed('sign up', () =>
          call('POST', '/auth/signup', {
            ip,
            body: {
              email: `load-${n}-${side}@example.test`,
              password: 'SyntheticPass123!',
              displayName: `Load ${side}`,
              city: 'Test',
            },
          }),
        );
        if (!made) return;
        two.push({ id: made.user.id, token: made.accessToken, ip });
      }
      const [one, other] = two;
      const invite = await timed('invite', () => call('POST', '/couples/invites', one));
      if (!invite) return;
      await timed('ask to connect', () =>
        call('POST', '/couples/invites/request', { ...other, body: { code: invite.inviteCode } }),
      );
      const done = await timed('approve', () =>
        call('POST', '/couples/invites/approve', { ...one, body: { requesterUserId: other.id } }),
      );
      if (done) pairs.push({ one, other });
    },
  );

  await inGroups(pairs, 40, async (pair) => {
    for (const who of [pair.one, pair.other]) {
      who.phone = await timed('open the connection', () => connect(who.token));
      if (who.phone) await timed('join the couple', () => who.phone.ask('couple:join', {}));
      if (who.phone) await timed('join Talk', () => who.phone.ask('talk:join', {}));
    }
  });
  const live = pairs.filter(({ one, other }) => one.phone && other.phone);
  const until = Date.now() + minutes * 60_000;
  const feelings = ['happy', 'loved', 'calm', 'excited'];
  await Promise.all(
    live.map(async ({ one, other }, n) => {
      await pause((n * 37) % 4000);
      const couple = (await timed('open the app', () => call('GET', '/couples/me', one)))?.couple;
      if (!couple) return;
      let heard;
      other.phone.heard = (event, payload) => heard?.(event, payload);
      const arrives = (match) =>
        new Promise((done, fail) => {
          const timer = setTimeout(() => fail(new Error('did not arrive in 10 s')), 10_000);
          heard = (event, payload) => match(event, payload) && (clearTimeout(timer), done());
        });
      for (let turn = 0; Date.now() < until; turn += 1) {
        const clientActionId = randomUUID();
        await timed('feeling, tap to partner', async () => {
          const there = arrives((event) => event === 'talk:state');
          there.catch(() => undefined);
          const reply = await one.phone.ask('talk:feeling:set', {
            clientActionId,
            coupleId: couple.id,
            feeling: feelings[turn % feelings.length],
          });
          if (!reply.ok) throw new Error(reply.code);
          await there;
        });
        await timed('message, send to partner', async () => {
          const there = arrives((event) => event === 'message:created');
          there.catch(() => undefined);
          await call('POST', '/messages', {
            ...one,
            body: { kind: 'chat', content: 'made-up words', clientMessageId: randomUUID() },
          });
          await there;
        });
        await timed('inbox', () => call('GET', '/notifications?grouped=1', other));
        await timed('read', () =>
          call('POST', '/messages/seen', { ...other, body: { upTo: new Date().toISOString() } }),
        );
        await pause(1500 + Math.random() * 2000);
      }
    }),
  );
  for (const { one, other } of live) {
    one.phone.close();
    other.phone.close();
  }

  const at = (sorted, share) =>
    Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]);
  const report = Object.fromEntries(
    Object.entries(times).map(([name, all]) => {
      const sorted = all.sort((a, b) => a - b);
      return [
        name,
        {
          count: sorted.length,
          p50: at(sorted, 0.5),
          p95: at(sorted, 0.95),
          p99: at(sorted, 0.99),
          max: Math.round(sorted.at(-1)),
        },
      ];
    }),
  );
  console.log(
    JSON.stringify({ couples: live.length, minutes, milliseconds: report, failures }, null, 2),
  );
} finally {
  server.kill('SIGTERM');
  const connection = await mongoose.createConnection(uri).asPromise();
  await connection.dropDatabase();
  await connection.close();
}
process.exit(0);
