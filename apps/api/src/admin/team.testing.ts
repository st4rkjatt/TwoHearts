import type { INestApplicationContext } from '@nestjs/common';

import { AdminAuthService } from './admin-auth.service';
import type { AdminRole } from './admin-roles';
import { codeAt, stepAt } from './one-time-code';

type Call = (
  method: string,
  path: string,
  token?: string,
  body?: unknown,
) => Promise<{ data?: unknown; body?: { data?: unknown } }>;

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
/** What an authenticator shows now for the key somebody typed into it. */
export function codeOf(codeKey: string): string {
  const bits = [...codeKey].map((letter) => LETTERS.indexOf(letter).toString(2).padStart(5, '0'));
  const bytes = (bits.join('').match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2));
  return codeAt(Buffer.from(bytes), stepAt(Date.now()));
}

/** For tests only: one of each role, made as the backend does and signed in as the website does. */
export async function teamOfThree(app: INestApplicationContext, call: Call) {
  const admins = app.get(AdminAuthService, { strict: false });
  const join = async (email: string, name: string, role: AdminRole) => {
    const { password, codeKey } = await admins.makeAccount(email, name, role);
    const body = { email, password, code: codeOf(codeKey) };
    const reply = await call('POST', '/admin/auth/sign-in', undefined, body);
    return ((reply.data ?? reply.body?.data) as { token: string }).token;
  };
  return {
    superAdmin: await join('owner@example.test', 'Owner', 'super_admin'),
    moderator: await join('moderator@example.test', 'moderator', 'moderator'),
    support: await join('support@example.test', 'support', 'support'),
  };
}
