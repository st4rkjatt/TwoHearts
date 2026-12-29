import { AuthRateLimiter } from '../auth/auth-rate-limiter';
import type { Letter, Mailer } from '../common/mailer';
import { AdminActivity } from './admin-activity';
import { AdminAuthService } from './admin-auth.service';
import { AdminDoor, STRANGERS_TRIES } from './admin-door';
import { InMemoryAdminStore } from './admin.store';
import { codeOf } from './team.testing';

// The real ones are slow on purpose, and tested where they belong.
jest.mock('../auth/passwords', () => ({
  hashPassword: async (password: string) => `hash of ${password}`,
  verifyPassword: async (password: string, hash?: string) => hash === `hash of ${password}`,
}));

const MINUTE = 60_000;
const HOME = '203.0.113.7';
const BAD = '198.51.100.9';
const WRONG = 'Email, password or code is wrong';

function build() {
  const letters: Array<Letter & { to: string }> = [];
  const mailer = {
    ready: true,
    send: jest.fn(async (to: string, letter: Letter) => void letters.push({ to, ...letter })),
  };
  const store = new InMemoryAdminStore();
  const activity = new AdminActivity(store);
  const door = new AdminDoor(store, new AuthRateLimiter(), activity, mailer as unknown as Mailer);
  const admins = new AdminAuthService(store, activity, door);
  const lines = async () =>
    (await store.lines()).items
      .filter(({ action }) => action.startsWith('sign-in-'))
      .map(({ by, action, detail }) => `${by}: ${action} ${detail}`);
  return { letters, mailer, store, door, admins, lines };
}

async function withOwner() {
  const t = build();
  const email = 'owner@example.test';
  const { password, codeKey } = await t.admins.makeAccount(email, 'Owner', 'super_admin');
  await t.admins.makeAccount('helper@example.test', 'Helper', 'support');
  const right = (ip: string) => {
    jest.advanceTimersByTime(MINUTE);
    return t.admins.signIn({ email, password, code: codeOf(codeKey) }, ip);
  };
  const guess = (ip: string, given: { email?: string; password?: string } = {}) =>
    t.admins.signIn({ email, password: 'a guess', code: '000000', ...given }, ip);
  const guesses = async (ip: string, count = 5) => {
    for (let i = 0; i < count; i++) await expect(guess(ip)).rejects.toThrow(WRONG);
  };
  return { ...t, password, right, guess, guesses };
}

describe('the door before the admin', () => {
  const before = { ...process.env };
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-12-28T10:00:00Z') });
    process.env.ADMIN_SECRET = 'only-for-this-test-0123456789';
    delete process.env.ADMIN_ALLOWED_IPS;
  });
  afterEach(() => {
    jest.useRealTimers();
    process.env = { ...before };
  });

  it('blocks an address after five wrong tries, every time for longer', async () => {
    const t = await withOwner();
    for (const [minutes, said] of [
      [15, '15 minutes'],
      [60, '1 hour'],
      [360, '6 hours'],
      [1440, '24 hours'],
      [1440, '24 hours'],
    ] as const) {
      await t.guesses(BAD);
      await expect(t.guess(BAD)).rejects.toThrow(`Too many wrong tries. Try again in ${said}.`);
      jest.advanceTimersByTime((minutes - 2) * MINUTE);
      // Not even with everything right, until the time is over.
      await expect(t.right(BAD)).rejects.toThrow('Try again in 1 minute.');
      jest.advanceTimersByTime(MINUTE);
    }
  });

  it('leaves other addresses alone, and forgets everything after signing in', async () => {
    const t = await withOwner();
    await t.guesses(BAD);
    await t.guesses(HOME, 4);
    await t.right(HOME);
    await t.guesses(HOME, 4);
    await t.right(HOME);
    await expect(t.guess(BAD)).rejects.toThrow('Too many wrong tries');
  });

  it('lets no more than five through when they all come at the same moment', async () => {
    const t = await withOwner();
    const answers = await Promise.allSettled(Array.from({ length: 30 }, () => t.guess(BAD)));
    const looked = answers.filter(
      (one) => one.status === 'rejected' && one.reason.message === WRONG,
    );
    expect(looked).toHaveLength(5);
  });

  it('counts a whole IPv6 network as one address', async () => {
    const t = await withOwner();
    for (let i = 1; i <= 5; i++) await t.guesses(`2001:db8:1:2::${i}`, 1);
    await expect(t.guess('2001:db8:1:2:ffff::9')).rejects.toThrow('Too many wrong tries');
    await t.guesses('2001:db8:1:3::1', 1);
  });

  it('stops guessing from many addresses, but never keeps the team out of its own', async () => {
    const t = await withOwner();
    await t.right(HOME);
    // Signing in for the first time was one of them.
    for (let i = 1; i < STRANGERS_TRIES; i++) await t.door.enter(`192.0.2.${i}`, undefined);
    for (const ip of ['192.0.2.200', '192.0.2.201']) {
      await expect(t.guess(ip)).rejects.toThrow('Try again in 15 minutes');
    }
    await expect(t.right(HOME)).resolves.toBeDefined();
    expect((await t.lines()).filter((line) => line.includes('sign-in-closed'))).toHaveLength(1);
    expect(t.letters.map(({ to, subject }) => `${to}: ${subject}`)).toEqual([
      'owner@example.test: Feelmii admin: many wrong sign-ins at once',
    ]);
    jest.advanceTimersByTime(15 * MINUTE);
    await t.guesses('192.0.2.202', 1);
  });

  it('is not used up by one blocked address that goes on', async () => {
    const t = await withOwner();
    await t.guesses(BAD);
    for (let i = 0; i < 2 * STRANGERS_TRIES; i++) await t.guess(BAD).catch(() => undefined);
    await t.guesses('192.0.2.1', 1);
  });

  it('writes down every try and the block, and tells the owners once an hour', async () => {
    const t = await withOwner();
    await t.guesses(BAD, 4);
    await expect(t.guess(BAD, { password: t.password })).rejects.toThrow(WRONG);
    await t.guess(BAD).catch(() => undefined);
    const tried = `Somebody: sign-in-refused as owner@example.test from ${BAD}`;
    expect(await t.lines()).toEqual([
      `Server: sign-in-blocked ${BAD} for 15 minutes`,
      `${tried}: right password, wrong code`,
      ...Array<string>(4).fill(tried),
    ]);
    expect(t.letters).toHaveLength(1);
    expect(t.letters[0]).toMatchObject({ to: 'owner@example.test' });
    expect(t.letters[0]!.text).toMatch(/198\.51\.100\.9.*\n.*15 minutes[\s\S]*right password/);
    expect(JSON.stringify([t.letters, await t.store.lines()])).not.toContain(t.password);
    await t.guesses('198.51.100.10');
    expect(t.letters).toHaveLength(1);
    jest.advanceTimersByTime(60 * MINUTE);
    await t.guesses('198.51.100.11');
    expect(t.letters).toHaveLength(2);
  });

  it('tells somebody that their account was used from a new address, not the first time', async () => {
    const t = await withOwner();
    await t.right(HOME);
    await t.right(HOME);
    expect(t.letters).toEqual([]);
    await t.right('203.0.113.50');
    await t.right('203.0.113.50');
    expect(t.letters).toHaveLength(1);
    expect(t.letters[0]!.text).toContain('203.0.113.50');
  });

  it('lets them in when no letter can be sent', async () => {
    const t = await withOwner();
    await t.right(HOME);
    t.mailer.send.mockRejectedValueOnce(new Error('Mail failed'));
    await expect(t.right('203.0.113.50')).resolves.toBeDefined();
    t.mailer.send.mockReturnValueOnce(new Promise(() => undefined));
    const owner = await t.store.findByEmail('owner@example.test');
    const waiting = t.door.right('203.0.113.51', owner!);
    await jest.advanceTimersByTimeAsync(9_000);
    await expect(waiting).resolves.toBeUndefined();
  });

  it('opens again for all when an account is made on the backend', async () => {
    const t = await withOwner();
    await t.guesses(HOME);
    await t.admins.makeAccount('new@example.test', 'New', 'support');
    await expect(t.right(HOME)).resolves.toBeDefined();
  });

  it('with a list of addresses, does not exist for any other', async () => {
    const t = await withOwner();
    process.env.ADMIN_ALLOWED_IPS = ` ${HOME}, 2001:db8:1:2::1`;
    await expect(t.right(HOME)).resolves.toBeDefined();
    await expect(t.right('2001:db8:1:2::77')).resolves.toBeDefined();
    await expect(t.right(BAD)).rejects.toThrow('Not Found');
    expect(() => t.door.assertOpenTo(BAD)).toThrow('Not Found');
    expect(() => t.door.assertOpenTo()).toThrow('Not Found');
  });
});
