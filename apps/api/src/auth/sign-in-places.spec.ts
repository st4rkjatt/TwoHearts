import { JwtService } from '@nestjs/jwt';

import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { AuthRateLimiter } from './auth-rate-limiter';
import { AuthService } from './auth.service';
import { type Caller, callerOf, networkOf } from './caller';
import type { FirebaseGoogleIdentity } from './firebase-google-identity';
import { InMemoryPlaceStore, SignInPlaces } from './sign-in-places';

const NOW = new Date('2026-12-28T10:00:00Z');
const HOUR = 60 * 60 * 1000;
const phoneA = '3f0c9a52-1111-4222-8333-444455556666';
const at = (last: number, phone?: string): Caller => ({
  ip: `203.0.113.${last}`,
  ...(phone ? { phone } : {}),
});

function build() {
  const repository = new InMemoryUsersRepository();
  const store = new InMemoryPlaceStore();
  const places = new SignInPlaces(store);
  const google = {
    verify: async (token: string) => ({ uid: token, email: `${token}@example.test` }),
  };
  const auth = new AuthService(
    new UsersService(repository),
    new JwtService({ secret: 'test-only-secret' }),
    repository,
    { ready: false, deliver: async () => undefined },
    new AuthRateLimiter(),
    google as unknown as FirebaseGoogleIdentity,
    places,
  );
  let count = 0;
  const join = async (caller: Caller, email = `person${(count += 1)}@example.test`) =>
    (await auth.signup({ email, password: 'Synthetic123!' }, caller)).user;
  return { repository, store, places, auth, join };
}

describe('where an account is used from', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate'] });
    process.env.SIGN_IN_PLACES = 'on';
  });
  afterEach(() => {
    jest.useRealTimers();
    delete process.env.SIGN_IN_PLACES;
  });

  it('reads only what an app may say, and does without it', () => {
    const headers = { 'x-feelmii-phone': phoneA, 'x-feelmii-build': 'Pixel <b>9</b>, Android 16' };
    expect(callerOf({ ip: '203.0.113.1', headers })).toEqual({
      ip: '203.0.113.1',
      phone: phoneA,
      build: 'Pixel b9b, Android 16',
    });
    expect(callerOf({ ip: undefined, headers: { 'x-feelmii-phone': '{"$gt":""}' } })).toEqual({});
  });

  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['2001:db8:12:34:aaaa:bbbb:cccc:dddd', '2001:db8:12:34::/64'],
    ['2001:0DB8:0012:0034::1', '2001:db8:12:34::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
  ])('takes %s as %s', (ip, network) => {
    expect(networkOf(ip)).toBe(network);
  });

  it('lets a phone make three accounts a day, whatever address it has', async () => {
    const { join, auth } = build();
    for (let i = 1; i <= 3; i++) await join(at(i, phoneA));
    await expect(join(at(4, phoneA))).rejects.toThrow('Too many new accounts');
    await expect(auth.googleLogin('newcomer', undefined, at(4, phoneA))).rejects.toThrow(
      'Too many new accounts',
    );
    await join(at(4, 'another-phone'));
    jest.advanceTimersByTime(24 * HOUR + 1);
    await join(at(4, phoneA));
  });

  it('makes no new account next to a suspended one, but lets the others there sign in', async () => {
    const { join, auth, repository } = build();
    const [bad] = [await join(at(1, phoneA)), await join(at(1, phoneA), 'partner@example.test')];
    await repository.updateById(bad.id, {
      suspendedAt: new Date(),
      suspendedUntil: new Date(+NOW + 48 * HOUR),
    });
    await expect(join(at(9, phoneA))).rejects.toThrow('is suspended or banned');
    // The same address is no reason: it may be a whole town.
    await join(at(1, 'another-phone'));
    await auth.login({ email: 'partner@example.test', password: 'Synthetic123!' }, at(1, phoneA));
    jest.advanceTimersByTime(48 * HOUR + 1);
    await join(at(9, phoneA));
    // A ban has no end.
    await repository.updateById(bad.id, { suspendedAt: new Date(), suspendedUntil: undefined });
    jest.advanceTimersByTime(400 * 24 * HOUR);
    await expect(join(at(9, phoneA))).rejects.toThrow(/banned.* write to \S+@\S+ from/);
  });

  it('stops a program that makes accounts from one address, also while nothing is kept', async () => {
    delete process.env.SIGN_IN_PLACES;
    const { join, store } = build();
    const homes = (i: number) => ({ ip: `2001:db8:12:34::${i.toString(16)}` });
    // Each password takes a while to hash, so only as many as it takes.
    await Promise.all(Array.from({ length: 60 }, (_, i) => join(homes(i))));
    await expect(join(homes(99))).rejects.toThrow('Too many attempts');
    expect(await store.peopleOn({ network: '2001:db8:12:34::/64' }, 10)).toEqual([]);
  }, 30_000);

  it('knows who shares a phone, and writes a phone that is still there down seldom', async () => {
    const { join, auth, places, store } = build();
    const people: Array<{ id: string; email: string }> = [];
    for (let i = 1; i <= 3; i++) people.push(await join(at(i, phoneA)));
    await join(at(1, 'another-phone'));
    expect((await places.peopleOnShared()).sort()).toEqual(people.map(({ id }) => id).sort());
    const around = await places.around(people[0]!.id);
    expect(around.samePhone).toHaveLength(2);
    expect(around.sameAddress).toBe(1);
    expect(around.places).toMatchObject([{ ip: '203.0.113.1', phone: phoneA, joined: true }]);

    const { refreshToken } = await auth.login(
      { email: people[0]!.email, password: 'Synthetic123!' },
      at(1, phoneA),
    );
    const last = async () => +(await store.of(people[0]!.id, 1))[0]!.lastAt - +NOW;
    jest.advanceTimersByTime(HOUR);
    const next = await auth.refresh(refreshToken, at(1, phoneA));
    expect(await last()).toBe(0);
    jest.advanceTimersByTime(6 * HOUR);
    await auth.refresh(next.refreshToken, at(1, phoneA));
    expect(await last()).toBe(7 * HOUR);
  });
});
