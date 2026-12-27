import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

/**
 * Off the thread that also carries everybody's messages: one check takes tens of milliseconds, and
 * ten people signing in at once used to hold up every chat for that long.
 */
const derive = (password: string, salt: string): Promise<Buffer> =>
  new Promise((resolve, reject) =>
    scrypt(password, salt, 64, (error, key) => (error ? reject(error) : resolve(key))),
  );

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${(await derive(password, salt)).toString('hex')}`;
}

const NOBODY = `${'0'.repeat(32)}:${'0'.repeat(128)}`;

/** Takes as long for an account that does not exist, so that time does not tell which ones do. */
export async function verifyPassword(password: string, encoded?: string): Promise<boolean> {
  const [salt, expected] = (encoded ?? NOBODY).split(':');
  if (!salt || !expected) return false;
  const actual = await derive(password, salt);
  const wanted = Buffer.from(expected, 'hex');
  return Boolean(encoded) && wanted.length === actual.length && timingSafeEqual(actual, wanted);
}
