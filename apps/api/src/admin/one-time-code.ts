import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

/** The six digits of an authenticator app (RFC 6238): SHA-1, 30 seconds, as every such app expects. */
const STEP_MS = 30_000;
const ISSUER = 'Feelmii Admin';
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export const newCodeKey = (): Buffer => randomBytes(20);

export function base32(bytes: Buffer): string {
  let bits = '';
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0');
  return (bits.match(/.{1,5}/g) ?? [])
    .map((five) => LETTERS[parseInt(five.padEnd(5, '0'), 2)])
    .join('');
}

/**
 * What the authenticator app calls it. The time tells a new entry from an older one for the same email,
 * which gives wrong codes from then on. No colon in it: apps cut the name there.
 */
export function entryName(email: string, made: Date): string {
  const time = made.toLocaleString('en-GB', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
  return `${email} (${time.replace(',', '').replace(':', '.')})`;
}

export function codeUrl(key: Buffer, name: string): string {
  const label = encodeURIComponent(`${ISSUER}:${name}`);
  return `otpauth://totp/${label}?secret=${base32(key)}&issuer=${encodeURIComponent(ISSUER)}`;
}

export const stepAt = (now: number): number => Math.floor(now / STEP_MS);

export function codeAt(key: Buffer, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', key).update(counter).digest();
  const start = digest[digest.length - 1]! & 15;
  const number = digest.readUInt32BE(start) & 0x7fffffff;
  return String(number % 1_000_000).padStart(6, '0');
}

/** Which 30 seconds a code belongs to; one step to each side, for a phone whose clock is a little off. */
export function matchingStep(key: Buffer, code: string, now: number): number | undefined {
  if (!/^\d{6}$/.test(code)) return undefined;
  const current = stepAt(now);
  return [current, current - 1, current + 1].find((step) =>
    timingSafeEqual(Buffer.from(codeAt(key, step)), Buffer.from(code)),
  );
}

const sealingKey = (secret: string) =>
  Buffer.from(hkdfSync('sha256', secret, '', 'feelmii-admin-codes', 32));

/** So that somebody who only gets the database cannot make codes. */
export function seal(key: Buffer, secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sealingKey(secret), iv);
  const closed = Buffer.concat([cipher.update(key), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), closed]).toString('base64');
}

/** Undefined when the server's secret is another one than it was sealed with. */
export function unseal(sealed: string, secret: string): Buffer | undefined {
  try {
    const bytes = Buffer.from(sealed, 'base64');
    const open = createDecipheriv('aes-256-gcm', sealingKey(secret), bytes.subarray(0, 12));
    open.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([open.update(bytes.subarray(28)), open.final()]);
  } catch {
    return undefined;
  }
}
