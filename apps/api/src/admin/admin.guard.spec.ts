import { AuthRateLimiter } from '../auth/auth-rate-limiter';
import { AdminGuard } from './admin.guard';

const SECRET = 'only-for-this-test-0123456789';
const from = (authorization?: string, ip = '10.0.0.1') =>
  ({ switchToHttp: () => ({ getRequest: () => ({ headers: { authorization }, ip }) }) }) as never;

describe('the owner-only addresses', () => {
  const before = process.env.ADMIN_SECRET;
  afterEach(() => {
    if (before === undefined) delete process.env.ADMIN_SECRET;
    else process.env.ADMIN_SECRET = before;
  });

  it('do not exist without a long password on the server', () => {
    const guard = new AdminGuard(new AuthRateLimiter());
    delete process.env.ADMIN_SECRET;
    expect(() => guard.canActivate(from('Bearer '))).toThrow('Not Found');
    process.env.ADMIN_SECRET = 'short';
    expect(() => guard.canActivate(from('Bearer short'))).toThrow('Not Found');
  });

  it('open with the password only, and close after ten wrong tries from one place', () => {
    process.env.ADMIN_SECRET = SECRET;
    const guard = new AdminGuard(new AuthRateLimiter());
    expect(guard.canActivate(from(`Bearer ${SECRET}`))).toBe(true);
    for (const wrong of [undefined, '', SECRET, 'Bearer ', `Bearer ${SECRET}x`, 'Basic abc']) {
      expect(() => guard.canActivate(from(wrong))).toThrow('Wrong admin password');
    }
    for (let i = 0; i < 4; i++) expect(() => guard.canActivate(from('Bearer no'))).toThrow();
    expect(() => guard.canActivate(from(`Bearer ${SECRET}`))).toThrow('Too many attempts');
    expect(guard.canActivate(from(`Bearer ${SECRET}`, '10.0.0.2'))).toBe(true);
  });
});
