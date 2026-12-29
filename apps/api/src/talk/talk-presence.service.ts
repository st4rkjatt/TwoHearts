import { BeforeApplicationShutdown, Injectable, Optional } from '@nestjs/common';
import type { Server } from 'socket.io';

import { CouplesService } from '../couples/couples.service';
import { userRoom } from '../messages/socket-rooms';
import { ActiveHours } from '../metrics/active-hours';
import { UsersService } from '../users/users.service';

export type TalkPresenceState = 'in_talk' | 'online' | 'offline';

export interface TalkPresence {
  state: TalkPresenceState;
  /** Only while offline, and only when that person shares it. */
  lastSeenAt?: string;
  /** On the drawing canvas; beside `state`, which an older app knows only three words for. */
  drawing?: true;
}

/**
 * How long a lost connection may last before the partner is told. Phones reconnect every time a
 * login token expires, and on every weak signal; none of that is "offline".
 */
export const OFFLINE_GRACE_MS = 5000;
/** The connection already was silent for seconds before it was given up. */
export const ENDED_GRACE_MS = 1500;

type Leaving = { timer: ReturnType<typeof setTimeout>; at: Date };
/** Told each time it is settled whether someone is in Talk; `at` is when they left it. */
export type WhereaboutsWatcher = (userId: string, inTalk: boolean, at: Date) => Promise<void>;

const isOnScreen = ({ data }: { data: { appInBackground?: boolean } }) =>
  data.appInBackground !== true;

@Injectable()
export class TalkPresenceService implements BeforeApplicationShutdown {
  private server?: Server;
  private readonly leaving = new Map<string, Leaving>();
  private watcher?: WhereaboutsWatcher;

  constructor(
    private readonly couplesService: CouplesService,
    private readonly usersService: UsersService,
    @Optional() private readonly hours?: ActiveHours,
  ) {}

  attach(server: Server): void {
    this.server = server;
    this.hours?.askWhoIsHere(() => this.howManyAreHere());
  }

  /** Everybody whose app is on the screen right now, each once however many phones they have. */
  private async howManyAreHere(): Promise<number> {
    const here = (await this.server?.fetchSockets())?.filter(isOnScreen) ?? [];
    return new Set(here.flatMap(({ data }) => data.userId ?? [])).size;
  }

  private async noteSeen(userId: string, at: Date): Promise<void> {
    const before = await this.usersService.seen(userId, at);
    this.hours?.seen(at, before);
  }

  /** A visit needs to know who is out of Talk (T5.8). */
  watch(watcher: WhereaboutsWatcher): void {
    this.watcher = watcher;
  }

  /** Read from the live sockets each time, so it can never disagree with who is connected. */
  async presenceOf(userId: string, coupleId: string): Promise<TalkPresence> {
    const sockets = await this.openSockets(userId);
    const drawing = sockets.some(
      ({ data }) =>
        data.activeDrawingCoupleId === coupleId && typeof data.activeDrawingStreamId === 'string',
    )
      ? { drawing: true as const }
      : {};
    if (sockets.some((socket) => socket.data.activeTalkCoupleId === coupleId)) {
      return { state: 'in_talk', ...drawing };
    }
    if (sockets.length > 0) return { state: 'online', ...drawing };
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

  /** Of phones whose app is on the screen. An older app does not say, and counts as being there. */
  private async openSockets(userId: string) {
    const sockets = this.server ? await this.server.in(userRoom(userId)).fetchSockets() : [];
    return sockets.filter(isOnScreen);
  }

  /** The app went to the background or came back, or a canvas was opened or closed. */
  async moved(userId: string, active: boolean): Promise<void> {
    if (active) {
      await this.connected(userId, false);
      return;
    }
    // Leaving for the camera or a call and coming straight back is no leaving.
    if ((await this.openSockets(userId)).length === 0) this.disconnected(userId);
    else await this.announce(userId);
  }

  /** Tells only the partner, on their own sockets. `at`: when they left, if they did. */
  async announce(userId: string, at: Date = new Date()): Promise<void> {
    const couple = await this.couplesService.getMyCouple({ id: userId, email: '' });
    if (couple?.status !== 'connected' || !couple.partner) return;
    const presence = await this.presenceOf(userId, couple.id);
    this.server?.to(userRoom(couple.partner.id)).emit('talk:presence', {
      userId,
      ...presence,
      serverNow: new Date().toISOString(),
    });
    // Presence is told either way; a visit that cannot be updated ends later, by time.
    await this.watcher?.(userId, presence.state === 'in_talk', at).catch(() => undefined);
  }

  async connected(userId: string, rejoining = true): Promise<void> {
    // A crash leaves no goodbye. Every (re)connect renews the last known moment.
    await this.noteSeen(userId, new Date());
    // A quick return says nothing yet: the phone is about to rejoin Talk if it was there.
    if (rejoining && this.leaving.has(userId)) return;
    const left = this.leaving.get(userId);
    if (left) clearTimeout(left.timer);
    this.leaving.delete(userId);
    await this.announce(userId);
  }

  disconnected(userId: string, graceMs = OFFLINE_GRACE_MS): void {
    const pending = this.leaving.get(userId);
    if (pending) clearTimeout(pending.timer);
    const timer = setTimeout(() => {
      this.settle(userId).catch(() => undefined);
    }, graceMs);
    timer.unref?.();
    this.leaving.set(userId, { timer, at: new Date() });
  }

  private async settle(userId: string): Promise<void> {
    const left = this.leaving.get(userId);
    if (!left) return;
    const sockets = await this.openSockets(userId);
    if (sockets.length === 0) await this.noteSeen(userId, left.at);
    if (this.leaving.get(userId) === left) this.leaving.delete(userId);
    await this.announce(userId, left.at);
  }

  async beforeApplicationShutdown(): Promise<void> {
    const left = [...this.leaving];
    this.leaving.clear();
    await Promise.allSettled(
      left.map(([userId, { timer, at }]) => {
        clearTimeout(timer);
        return this.noteSeen(userId, at);
      }),
    );
  }
}
