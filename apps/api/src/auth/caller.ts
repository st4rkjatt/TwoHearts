import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { isIP } from 'node:net';

/** Where a request comes from. The phone and the build are what the app says; nobody has to say them. */
export type Caller = { ip?: string; phone?: string; build?: string };

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

export function callerOf({ ip, headers }: Pick<Request, 'ip' | 'headers'>): Caller {
  const phone = text(headers['x-feelmii-phone']);
  const build = text(headers['x-feelmii-build'])
    .replace(/[^\w .,()+-]/g, '')
    .trim()
    .slice(0, 100);
  return {
    ...(ip ? { ip } : {}),
    ...(/^[\w-]{8,64}$/.test(phone) ? { phone } : {}),
    ...(build ? { build } : {}),
  };
}

export const CalledFrom = createParamDecorator((_data: unknown, context: ExecutionContext) =>
  callerOf(context.switchToHttp().getRequest<Request>()),
);

/**
 * What counts as one address. With IPv6 every home and every phone gets 2^64 of them, so there it is the
 * first half that tells one from another.
 */
export function networkOf(ip: string): string {
  const plain = ip.replace(/^::ffff:(?=\d+\.)/i, '');
  if (isIP(plain) !== 6) return plain;
  const [start = '', end] = plain.split('%')[0]!.split('::');
  const groups = start ? start.split(':') : [];
  if (end !== undefined) {
    const rest = end ? end.split(':') : [];
    groups.push(...Array<string>(8 - groups.length - rest.length).fill('0'), ...rest);
  }
  const first = groups.slice(0, 4).map((group) => parseInt(group, 16).toString(16));
  return `${first.join(':')}::/64`;
}
