import { HttpException, Inject, Injectable, NotFoundException } from '@nestjs/common';

import { AuthRateLimiter } from '../auth/auth-rate-limiter';
import { networkOf } from '../auth/caller';
import { type Letter, Mailer } from '../common/mailer';
import { AdminActivity } from './admin-activity';
import { ADMIN_STORE, type AdminStore, type StoredAdmin } from './admin.store';

const MINUTE_MS = 60_000;
/** Wrong sign-ins from one address until it is blocked. */
export const TRIES = 5;
/** The first block, the second, and so on; the last one for every block after it. */
export const BLOCK_MINUTES = [15, 60, 6 * 60, 24 * 60] as const;
/** So long after the last try an address starts again with the shortest block. */
const REMEMBERED_MS = 48 * 60 * MINUTE_MS;
/** All together, from addresses nobody of the team has signed in from. */
export const STRANGERS_TRIES = 60;
const STRANGERS_MS = 15 * MINUTE_MS;
/** Nobody waits longer than this for a letter to leave. */
const LETTER_MS = 8_000;

const placeOf = (ip: string) => networkOf(ip) || 'an unknown address';

function lasting(minutes: number): string {
  const [count, unit] = minutes < 60 ? [minutes, 'minute'] : [Math.ceil(minutes / 60), 'hour'];
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

const tooMany = (minutes: number) =>
  new HttpException(`Too many wrong tries. Try again in ${lasting(minutes)}.`, 429);

/**
 * Stands before the sign-in of the team. An address with five wrong tries is blocked, every time for
 * longer. Many addresses at once are stopped together, but never those the team has used before: nobody
 * can lock the team out by guessing. What it knows is in the database, so a restart forgives nothing.
 */
@Injectable()
export class AdminDoor {
  constructor(
    @Inject(ADMIN_STORE) private readonly store: AdminStore,
    private readonly limiter: AuthRateLimiter,
    private readonly activity: AdminActivity,
    private readonly mailer: Mailer,
  ) {}

  /** With ADMIN_ALLOWED_IPS the admin addresses do not exist for anybody else. */
  assertOpenTo(ip = ''): void {
    const allowed = (process.env.ADMIN_ALLOWED_IPS ?? '').split(',').flatMap((one) => {
      const address = one.trim();
      return address ? [networkOf(address)] : [];
    });
    if (allowed.length > 0 && !allowed.includes(networkOf(ip))) throw new NotFoundException();
  }

  /**
   * Counted before the password is looked at, so that many tries at the same moment count too. Gives back
   * for how many minutes this last try has blocked the address, unless it turns out to be right.
   */
  async enter(ip: string, admin: StoredAdmin | undefined): Promise<number | undefined> {
    const network = placeOf(ip);
    const now = new Date();
    const place = await this.store.takeTry(network, TRIES, now, new Date(+now + REMEMBERED_MS));
    if (!place.taken) {
      throw tooMany(place.until ? Math.ceil((+place.until - +now) / MINUTE_MS) : BLOCK_MINUTES[0]);
    }
    // Only tries that counted: one blocked address alone cannot use up what is there for all.
    if (!admin?.networks?.includes(network)) await this.enterAsStranger();
    if (place.tries < TRIES) return undefined;
    const minutes = BLOCK_MINUTES[Math.min(place.blocks, BLOCK_MINUTES.length - 1)]!;
    await this.store.block(network, new Date(+now + minutes * MINUTE_MS));
    return minutes;
  }

  private async enterAsStranger(): Promise<void> {
    try {
      this.limiter.check('admin-login:strangers', STRANGERS_TRIES, STRANGERS_MS);
    } catch {
      if (this.first('admin-login:closed', STRANGERS_MS)) {
        await this.activity.note('Server', 'sign-in-closed', {
          detail: `for 15 minutes to new addresses, after ${STRANGERS_TRIES} tries from many of them`,
        });
        await this.tellTheOwners({
          subject: 'Feelmii admin: many wrong sign-ins at once',
          text: `More than ${STRANGERS_TRIES} sign-ins were tried within 15 minutes from addresses the team has never used. New addresses have to wait for now. Addresses the team has used before still work.`,
        });
      }
      throw tooMany(STRANGERS_MS / MINUTE_MS);
    }
  }

  /** Written down with the address. Which part was right is for the team only, never in the answer. */
  async wrong(
    ip: string,
    email: string,
    { knewPassword, blockedFor }: { knewPassword: boolean; blockedFor?: number },
  ): Promise<void> {
    const network = placeOf(ip);
    const as = `as ${email.slice(0, 80)} from ${network}`;
    await this.activity.note('Somebody', 'sign-in-refused', {
      detail: knewPassword ? `${as}: right password, wrong code` : as,
    });
    if (!blockedFor) return;
    const detail = `${network} for ${lasting(blockedFor)}`;
    await this.activity.note('Server', 'sign-in-blocked', { detail });
    if (!this.first('admin-login:told', 60 * MINUTE_MS)) return;
    await this.tellTheOwners({
      subject: 'Feelmii admin: an address was blocked',
      text: [
        `${TRIES} wrong sign-ins came from ${network}, the last one as ${email.slice(0, 80)}.`,
        `It is blocked for ${lasting(blockedFor)}, and longer every time it goes on.`,
        ...(knewPassword
          ? ['', 'The last try had the right password. Make a new one on the backend now.']
          : []),
        '',
        'Every try is in the admin under Activity. Further blocks within the hour send no letter.',
      ].join('\n'),
    });
  }

  /** Forgets the wrong tries of this address and remembers it as one of theirs. */
  async right(ip: string, admin: StoredAdmin): Promise<void> {
    const network = placeOf(ip);
    await this.store.forgetTries(network);
    const known = admin.networks ?? [];
    if (known.includes(network)) return;
    await this.store.knowNetwork(admin.id, network);
    if (known.length === 0) return;
    await this.tell([admin.email], {
      subject: 'Feelmii admin: signed in from a new address',
      text: `Your account was just used from ${network}, for the first time.\n\nWas it not you? Then somebody has your password and your authenticator. Make a new account on the backend now: that ends every open session.`,
    });
  }

  private async tellTheOwners(letter: Letter): Promise<void> {
    const team = await this.store.list();
    const owners = team.filter(({ role }) => role === 'super_admin').map(({ email }) => email);
    await this.tell(owners, letter);
  }

  /** A letter that cannot be sent must never keep anybody in or out. */
  private async tell(emails: string[], letter: Letter): Promise<void> {
    if (!this.mailer.ready) return;
    let timer: NodeJS.Timeout | undefined;
    const patience = new Promise((done) => (timer = setTimeout(done, LETTER_MS)));
    const sent = Promise.allSettled(emails.map((email) => this.mailer.send(email, letter)));
    await Promise.race([sent, patience]);
    clearTimeout(timer);
  }

  private first(what: string, withinMs: number): boolean {
    try {
      this.limiter.check(what, 1, withinMs);
      return true;
    } catch {
      return false;
    }
  }
}
