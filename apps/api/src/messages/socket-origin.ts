import type { IncomingMessage } from 'node:http';

type OriginCheck = (error: Error | null, options: { origin: boolean }) => void;

/**
 * React Native adds the server's own address as Origin to every WebSocket. Refusing it left the
 * phone apps on slow polling for good. A website cannot fake this header, and every connection
 * still has to sign in with a token.
 */
export function isAllowedSocketOrigin(
  origin: string | undefined,
  host: string | undefined,
  allowedOrigins: string,
): boolean {
  if (!origin) return true;
  const configured = allowedOrigins.split(',').map((value) => value.trim());
  if (configured.includes('*') || configured.includes(origin)) return true;
  try {
    return Boolean(host) && new URL(origin).host === host;
  } catch {
    return false;
  }
}

/** Every gateway shares one server, set up by whichever loads first, so they must all agree. */
export const socketOptions = {
  cors: socketCors as never,
  // A phone that loses its network says no goodbye. It counts as gone when it misses one question:
  // after 13 seconds at most, and with ENDED_GRACE_MS the partner hears of it within 15.
  pingInterval: 7000,
  pingTimeout: 6000,
};

/** Per-request CORS options, because the rule needs the Host header. */
export function socketCors(request: IncomingMessage, done: OriginCheck): void {
  const allowed = isAllowedSocketOrigin(
    request.headers.origin,
    request.headers.host,
    process.env.ALLOWED_ORIGINS ?? '*',
  );
  done(allowed ? null : new Error('Origin is not allowed'), { origin: allowed });
}
