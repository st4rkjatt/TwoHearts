import { AuthRateLimiter } from '../auth/auth-rate-limiter';
import { Mailer } from '../common/mailer';
import { AdminActivity } from './admin-activity';
import { AdminAuthService } from './admin-auth.service';
import { AdminDoor } from './admin-door';
import type { AdminRole } from './admin-roles';
import { InMemoryAdminStore } from './admin.store';
import { base32, codeAt, matchingStep, newCodeKey, seal, stepAt, unseal } from './one-time-code';
import { codeOf } from './team.testing';

const SECRET = 'only-for-this-test-0123456789';
const NOW = new Date('2026-12-28T10:00:00Z');
const MINUTE = 60_000;

function build() {
  const store = new InMemoryAdminStore();
  const activity = new AdminActivity(store);
  const door = new AdminDoor(store, new AuthRateLimiter(), activity, new Mailer());
  const admins = new AdminAuthService(store, activity, door);
  const make = async (name: string, role: AdminRole = 'super_admin') => {
    const email = `${name}@example.test`;
    const { password, codeKey } = await admins.makeAccount(email, name, role);
    return { email, password, codeKey };
  };
  type Made = Awaited<ReturnType<typeof make>>;
  const signIn = ({ email, password, codeKey }: Made) =>
    admins.signIn({ email, password, code: codeOf(codeKey) });
  const join = async (name: string, role?: AdminRole) => signIn(await make(name, role));
  return { store, admins, make, signIn, join };
}

describe('the team', () => {
  const before = process.env.ADMIN_SECRET;
  beforeEach(() => {
    jest.useFakeTimers({ now: NOW });
    process.env.ADMIN_SECRET = SECRET;
  });
  afterEach(() => {
    jest.useRealTimers();
    if (before === undefined) delete process.env.ADMIN_SECRET;
    else process.env.ADMIN_SECRET = before;
  });

  it('does not exist without a long secret on the server', async () => {
    const { admins, make } = build();
    for (const secret of [undefined, 'short']) {
      if (secret) process.env.ADMIN_SECRET = secret;
      else delete process.env.ADMIN_SECRET;
      await expect(make('owner')).rejects.toThrow('Not Found');
      await expect(admins.whoIs('anything')).rejects.toThrow('Not Found');
      await expect(
        admins.signIn({ email: 'a@example.test', password: 'x', code: '000000' }),
      ).rejects.toThrow('Not Found');
    }
  });

  it('gives a password nobody can guess and the role that was asked for', async () => {
    const t = build();
    const [owner, mod] = [await t.make('owner'), await t.make('mod', 'moderator')];
    for (const { password } of [owner, mod])
      expect(password).toMatch(/^([a-z2-7]{4}-){5}[a-z2-7]{4}$/);
    expect(owner.password).not.toBe(mod.password);
    expect(owner.codeKey).not.toBe(mod.codeKey);
    expect((await t.signIn(owner)).admin).toMatchObject({ role: 'super_admin', name: 'owner' });
    const { admin } = await t.signIn(mod);
    expect(admin.permissions).toContain('reports');
    expect(admin.permissions).not.toContain('deletions.erase');
  });

  it('asks for email, password and code, does not say which was wrong, and takes a code once', async () => {
    const t = build();
    const { codeKey, ...rest } = await t.make('owner');
    const right = { ...rest, code: codeOf(codeKey) };
    for (const wrong of [
      { email: 'nobody@example.test' },
      { password: 'another one' },
      { code: '000000' },
    ]) {
      await expect(t.admins.signIn({ ...right, ...wrong })).rejects.toThrow(
        'Email, password or code is wrong',
      );
    }
    expect((await t.admins.signIn(right)).admin.email).toBe(right.email);
    for (let i = 0; i < 5; i++) {
      await expect(t.admins.signIn(right)).rejects.toThrow('used already');
    }
    await expect(t.admins.signIn(right)).rejects.toThrow('Too many wrong tries');
  });

  it('ends a session after 30 minutes without use, after 12 hours, and on signing out', async () => {
    const t = build();
    const { token } = await t.join('owner');
    for (let i = 0; i < 24; i++) {
      jest.advanceTimersByTime(29 * MINUTE);
      expect(await t.admins.whoIs(token)).toMatchObject({ name: 'owner' });
    }
    jest.advanceTimersByTime(29 * MINUTE);
    expect(await t.admins.whoIs(token)).toBeUndefined();

    const mod = await t.join('mod', 'moderator');
    jest.advanceTimersByTime(30 * MINUTE);
    expect(await t.admins.whoIs(mod.token)).toBeUndefined();

    const again = await t.join('owner');
    await t.admins.signOut(again.token);
    expect(await t.admins.whoIs(again.token)).toBeUndefined();
  });

  it('removes somebody at once, but nobody themselves', async () => {
    const t = build();
    const { admin: owner } = await t.join('owner');
    const mod = await t.join('mod', 'moderator');
    await t.admins.remove(owner, mod.admin.id);
    expect(await t.admins.whoIs(mod.token)).toBeUndefined();
    await expect(t.admins.remove(owner, mod.admin.id)).rejects.toThrow('not in the team');
    await expect(t.admins.remove(owner, owner.id)).rejects.toThrow('Another');
    expect((await t.admins.team()).map(({ name }) => name)).toEqual(['owner']);
  });

  it('made again: a new password, key and role, and the old ones end at once', async () => {
    const t = build();
    const old = await t.make('mod', 'moderator');
    const first = await t.signIn(old);
    const fresh = await t.make('mod', 'support');
    expect(await t.admins.whoIs(first.token)).toBeUndefined();
    await expect(t.signIn(old)).rejects.toThrow('wrong');
    await expect(t.signIn({ ...fresh, codeKey: old.codeKey })).rejects.toThrow('wrong');
    expect((await t.signIn(fresh)).admin).toMatchObject({ id: first.admin.id, role: 'support' });
    expect(await t.admins.team()).toHaveLength(1);
  });

  it('made again: the new entry has another name in the app, and only its codes are right', async () => {
    const { admins } = build();
    const [email, name] = ['asha@example.test', 'asha'];
    const old = await admins.makeAccount(email, name, 'super_admin');
    jest.setSystemTime(new Date(NOW.getTime() + 5 * MINUTE));
    const made = await admins.makeAccount(email, name, 'super_admin');
    expect([old.entry, made.entry]).toEqual([
      'asha@example.test (28 Dec 15.30)',
      'asha@example.test (28 Dec 15.35)',
    ]);
    expect(decodeURIComponent(made.codeUrl)).toContain(`totp/Feelmii Admin:${made.entry}?secret=`);
    expect(await admins.isCodeOf(email, codeOf(old.codeKey))).toBe(false);
    // Trying it out leaves the code good for signing in.
    const code = codeOf(made.codeKey);
    expect(await admins.isCodeOf(email, code)).toBe(true);
    await admins.signIn({ email, password: made.password, code });
  });

  it('writes down who did what, and nothing secret', async () => {
    const t = build();
    const made = await t.make('owner');
    const { token } = await t.signIn(made);
    const { items: lines } = await t.store.lines();
    expect(lines.map(({ by, action }) => `${by}: ${action}`)).toEqual([
      'owner: signed-in',
      'Server: account-made',
    ]);
    const kept = JSON.stringify([lines, await t.store.list()]);
    for (const secret of [token, made.password, made.codeKey]) expect(kept).not.toContain(secret);
  });
});

describe('the six digits', () => {
  // RFC 6238, appendix B, cut to six digits.
  const key = Buffer.from('12345678901234567890');
  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1234567890, '005924'],
    [20000000000, '353130'],
  ])('are the ones every authenticator shows at %i', (seconds, code) => {
    expect(codeAt(key, stepAt(seconds * 1000))).toBe(code);
  });

  it('may be 30 seconds off, not more', () => {
    const now = +NOW;
    const step = stepAt(now);
    for (const off of [-1, 0, 1])
      expect(matchingStep(key, codeAt(key, step + off), now)).toBe(step + off);
    for (const off of [-2, 2])
      expect(matchingStep(key, codeAt(key, step + off), now)).toBeUndefined();
    expect(matchingStep(key, 'abcdef', now)).toBeUndefined();
  });

  it('come from a key only this server can open', () => {
    const fresh = newCodeKey();
    expect(base32(fresh)).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    const sealed = seal(fresh, SECRET);
    expect(unseal(sealed, SECRET)).toEqual(fresh);
    expect(unseal(sealed, `${SECRET}!`)).toBeUndefined();
  });
});
