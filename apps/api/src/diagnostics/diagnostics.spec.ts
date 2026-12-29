import { AuthRateLimiter } from '../auth/auth-rate-limiter';
import { CrashReportsService, InMemoryCrashStore } from './crash-reports';
import { redact } from './redact';

const crash = {
  source: 'js' as const,
  appVersion: '1.4.0+21',
  name: 'TypeError',
  message: 'Cannot read property "partner" of undefined for priya@example.test',
  stack: 'at Talk (index.android.bundle:1:23456)\nat https://api.example.test/x?t=abc',
};

afterEach(() => delete process.env.CRASH_REPORTS);

it('takes out everything that could name a person or open a door', () => {
  const text = redact(
    'mail priya@example.test, token=abc.def "I miss you so much" 9876543210 https://x.test/join#t=zz AbCdEfGhIjKlMnOpQrStUvWxYz012345',
    500,
  );
  expect(text).not.toMatch(/priya|abc\.def|miss|98765|join|AbCd/);
  expect(redact('Cannot read property "partner" of undefined', 200)).toContain('"partner"');
});

it('keeps nothing while it is off, and one entry with a count when it is on', async () => {
  const service = new CrashReportsService(new InMemoryCrashStore(), new AuthRateLimiter());
  expect(await service.add(crash, '10.0.0.1')).toEqual({ kept: false });
  expect(await service.list({})).toEqual({ on: false, versions: [], items: [] });
  process.env.CRASH_REPORTS = 'on';
  await service.add(crash, '10.0.0.1');
  await service.add(crash, '10.0.0.2');
  const { items } = await service.list({});
  expect(items).toMatchObject([{ count: 2, name: 'TypeError' }]);
  const kept = await service.one(items[0]!.fingerprint);
  expect(kept.message).toContain('Cannot read property');
  expect(JSON.stringify([items, kept])).not.toMatch(/priya|10\.0\.0|api\.example/);
  for (let i = 0; i < 19; i += 1) await service.add(crash, '10.0.0.1');
  await expect(service.add(crash, '10.0.0.1')).rejects.toThrow('Too many');
});

it('filters by where it was, by version and by words, the newest version first', async () => {
  process.env.CRASH_REPORTS = 'on';
  const service = new CrashReportsService(new InMemoryCrashStore(), new AuthRateLimiter());
  for (const appVersion of ['1.9.0', '1.10.0']) await service.add({ ...crash, appVersion });
  await service.add({ ...crash, source: 'unity', name: 'NullReference', stack: 'at Room.Hug' });
  const names = async (query: object) => (await service.list(query)).items.length;
  expect((await service.list({})).versions).toEqual(['1.10.0', '1.9.0', '1.4.0+21']);
  expect(await names({ source: 'unity' })).toBe(1);
  expect(await names({ appVersion: '1.9.0' })).toBe(1);
  expect(await names({ text: 'room.hug' })).toBe(1);
  expect(await names({ text: 'room.hug', source: 'js' })).toBe(0);
  await expect(service.one('0'.repeat(64))).rejects.toThrow('gone');
});
