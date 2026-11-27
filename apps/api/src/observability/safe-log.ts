const PRIVATE_KEYS = new Set([
  'authorization',
  'cookie',
  'content',
  'drawing',
  'password',
  'secret',
  'token',
]);

export function sanitizeLogContext(context: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(context).map(([key, value]) => [
      key,
      PRIVATE_KEYS.has(key.toLowerCase()) ? '[REDACTED]' : value,
    ]),
  );
}
