import { BeforeApplicationShutdown, Injectable } from '@nestjs/common';
import type { Server } from 'socket.io';

import { CouplesService } from '../couples/couples.service';
import { userRoom } from '../messages/socket-rooms';
import { UsersService } from '../users/users.service';

export type TalkPresenceState = 'in_talk' | 'online' | 'offline';

export interface TalkPresence {
  state: TalkPresenceState;
  /** Only while offline, and only when that person shares it. */
  lastSeenAt?: string;
}

/**
 * How long a lost connection may last before the partner is told. Phones reconnect every time a
 * login token expires, and on every weak signal; none of that is "offline".
 */
export const OFFLINE_GRACE_MS = 5000;

type Leaving = { timer: ReturnType<typeof setTimeout>; at: Date };

@Injectable()
export class TalkPresenceService implements BeforeApplicationShutdown {
  private server?: Server;
  private readonly leaving = new Map<string, Leaving>();

  constructor(
    private readonly couplesService: CouplesService,
    private readonly usersService: UsersService,
  ) {}

  attach(server: Server): void {
    this.server = server;
  }

  /** Read from the live sockets each time, so it can never disagree with who is connected. */
  async presenceOf(userId: string, coupleId: string): Promise<TalkPresence> {
    const sockets = this.server ? await this.server.in(userRoom(userId)).fetchSockets() : [];
    if (sockets.some((socket) => socket.data.activeTalkCoupleId === coupleId)) {
      return { state: 'in_talk' };
    }
    if (sockets.length > 0) return { state: 'online' };
    const user = await this.usersService.findById(userId);
    // Still inside the grace time: the stored value is older than the truth.
    const lastSeenAt = this.leaving.get(userId)?.at ?? user.lastSeenAt;
    return {
      state: 'offline',
      ...(user.shareLastSeen !== false && lastSeenAt
        ? { lastSeenAt: lastSeenAt.toISOString() }
        : {}),
    };
  }

  /** Tells only the partner, on their own sockets. */
  async announce(userId: string): Promise<void> {
    const couple = await this.couplesService.getMyCouple({ id: userId, email: '' });
    if (couple?.status !== 'connected' || !couple.partner) return;
    const presence = await this.presenceOf(userId, couple.id);
    this.server?.to(userRoom(couple.partner.id)).emit('talk:presence', {
      userId,
      ...presence,
      serverNow: new Date().toISOString(),
    });
  }

  async connected(userId: string): Promise<void> {
    // A crash leaves no goodbye. Every (re)connect renews the last known moment.
    await this.usersService.updateById(userId, { lastSeenAt: new Date() });
    // A quick return says nothing yet: the phone is about to rejoin Talk if it was there.
    if (!this.leaving.has(userId)) await this.announce(userId);
  }

  disconnected(userId: string): void {
    const pending = this.leaving.get(userId);
    if (pending) clearTimeout(pending.timer);
    const timer = setTimeout(() => {
      this.settle(userId).catch(() => undefined);
    }, OFFLINE_GRACE_MS);
    timer.unref?.();
    this.leaving.set(userId, { timer, at: new Date() });
  }

  private async settle(userId: string): Promise<void> {
    const left = this.leaving.get(userId);
    if (!left) return;
    const sockets = this.server ? await this.server.in(userRoom(userId)).fetchSockets() : [];
    if (sockets.length === 0) await this.usersService.updateById(userId, { lastSeenAt: left.at });
    if (this.leaving.get(userId) === left) this.leaving.delete(userId);
    await this.announce(userId);
  }

  async beforeApplicationShutdown(): Promise<void> {
    const left = [...this.leaving];
    this.leaving.clear();
    await Promise.allSettled(
      left.map(([userId, { timer, at }]) => {
        clearTimeout(timer);
        return this.usersService.updateById(userId, { lastSeenAt: at });
      }),
    );
  }
}
