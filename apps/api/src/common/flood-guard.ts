import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { IoAdapter } from '@nestjs/platform-socket.io';
import type { NextFunction, Request, Response } from 'express';
import type { IncomingMessage } from 'node:http';
import type { Server, ServerOptions } from 'socket.io';

import { networkOf } from '../auth/caller';

/**
 * From one address. A mobile network can put many phones behind one, so this is far above what a few dozen
 * people using the app need, and far below what one computer can send.
 */
export const REQUESTS_PER_MINUTE = 1200;
/** Live connections open at the same time from one address. */
export const CONNECTIONS_AT_ONCE = 40;
/** A connection that never says who it is ends after this. */
const HELLO_MS = 20_000;
const MINUTE_MS = 60_000;

/**
 * Stops one address, or a few, from keeping the server busy. An attack from thousands of addresses at once
 * has to be stopped before it gets here: by the time it is counted, it has arrived.
 */
export class FloodGuard {
  private readonly logger = new Logger('FloodGuard');
  private requests = new Map<string, number>();
  private readonly connections = new Map<string, number>();
  private minuteEndsAt = 0;
  private told = false;

  constructor(
    private readonly requestsPerMinute = REQUESTS_PER_MINUTE,
    private readonly connectionsAtOnce = CONNECTIONS_AT_ONCE,
  ) {}

  /** Counts one more request. All counts start again every minute, so nothing has to be tidied up. */
  lets(ip: string): boolean {
    const now = Date.now();
    if (now >= this.minuteEndsAt) {
      this.requests = new Map();
      this.minuteEndsAt = now + MINUTE_MS;
      this.told = false;
    }
    const network = networkOf(ip);
    const count = (this.requests.get(network) ?? 0) + 1;
    this.requests.set(network, count);
    if (count <= this.requestsPerMinute) return true;
    if (!this.told) {
      this.told = true;
      this.logger.warn(JSON.stringify({ event: 'flood.refused' }));
    }
    return false;
  }

  secondsLeft(): number {
    return Math.max(1, Math.ceil((this.minuteEndsAt - Date.now()) / 1000));
  }

  letsConnect(ip: string): boolean {
    const open = this.connections.get(networkOf(ip)) ?? 0;
    return this.lets(ip) && open < this.connectionsAtOnce;
  }

  connected(ip: string): () => void {
    const network = networkOf(ip);
    this.connections.set(network, (this.connections.get(network) ?? 0) + 1);
    return () => {
      const left = (this.connections.get(network) ?? 1) - 1;
      if (left > 0) this.connections.set(network, left);
      else this.connections.delete(network);
    };
  }
}

/** As Express finds it with "trust proxy" 1: what the front end before the server has added last. */
function addressOf({ headers, socket }: IncomingMessage): string {
  const passed = headers['x-forwarded-for'];
  const last = (Array.isArray(passed) ? passed.join(',') : (passed ?? '')).split(',').at(-1);
  return last?.trim() || (socket.remoteAddress ?? '');
}

type EngineConnection = {
  request: IncomingMessage;
  once(event: 'close', done: () => void): void;
};

/** Live connections do not pass the web server's own steps, so they are counted here. */
class GuardedIoAdapter extends IoAdapter {
  constructor(
    app: NestExpressApplication,
    private readonly guard: FloodGuard,
  ) {
    super(app);
  }

  override createIOServer(port: number, options?: ServerOptions): Server {
    const server = super.createIOServer(port, {
      ...options,
      connectTimeout: HELLO_MS,
      allowRequest: (request, answer) => answer(null, this.guard.letsConnect(addressOf(request))),
    } as ServerOptions) as Server;
    server.engine?.on('connection', (connection: EngineConnection) => {
      connection.once('close', this.guard.connected(addressOf(connection.request)));
    });
    return server;
  }
}

/** Before the app starts to listen, and before any other step of its own. */
export function guardAgainstFloods(app: NestExpressApplication, guard = new FloodGuard()): void {
  app.use((request: Request, response: Response, next: NextFunction) => {
    if (guard.lets(request.ip ?? '')) return next();
    response
      .status(429)
      .set('Retry-After', String(guard.secondsLeft()))
      .json({
        success: false,
        error: { code: 'REQUEST_ERROR', message: 'Too many requests. Please wait a minute.' },
      });
  });
  app.useWebSocketAdapter(new GuardedIoAdapter(app, guard));
}
