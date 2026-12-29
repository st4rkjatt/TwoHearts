import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';

import { networkOf } from '../auth/caller';
import { hashPassword, verifyPassword } from '../auth/passwords';
import { AdminActivity } from './admin-activity';
import { AdminDoor } from './admin-door';
import { permissionsOf, type AdminPermission, type AdminRole } from './admin-roles';
import { ADMIN_STORE, type AdminStore, type StoredAdmin } from './admin.store';
import {
  base32,
  codeUrl,
  entryName,
  matchingStep,
  newCodeKey,
  seal,
  unseal,
} from './one-time-code';

export const ADMIN_SECRET_MIN = 24;
export const IDLE_MINUTES = 30;
export const SESSION_HOURS = 12;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const WRONG = 'Email, password or code is wrong';

export type CurrentAdminUser = { id: string; email: string; name: string; role: AdminRole };
export type AdminProfile = CurrentAdminUser & { permissions: readonly AdminPermission[] };
export type AdminSignIn = { token: string; admin: AdminProfile };

const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');

const toCurrent = ({ id, email, name, role }: StoredAdmin): CurrentAdminUser => ({
  id,
  email,
  name,
  role,
});

export const toProfile = (admin: CurrentAdminUser): AdminProfile => ({
  ...admin,
  permissions: permissionsOf(admin.role),
});

/**
 * Nobody can sign up, and nobody signed in can add somebody or change a role: that is done on the backend
 * only (make-admin.ts). Without an ADMIN_SECRET of at least 24 characters none of the admin addresses
 * exist.
 */
@Injectable()
export class AdminAuthService {
  constructor(
    @Inject(ADMIN_STORE) private readonly store: AdminStore,
    private readonly activity: AdminActivity,
    private readonly door: AdminDoor,
  ) {}

  private secret(): string {
    const secret = process.env.ADMIN_SECRET ?? '';
    if (secret.length < ADMIN_SECRET_MIN) throw new NotFoundException();
    return secret;
  }

  /**
   * The only way into the team, and no web address leads to it: make-admin.ts calls it, from a computer
   * that may write to the database. For somebody who is in already it makes a new password and a new
   * authenticator key; the old ones, and every open session, end at once. Only shown here: the password
   * is kept as a hash and the key is sealed.
   */
  async makeAccount(email: string, name: string, role: AdminRole) {
    const key = newCodeKey();
    const createdAt = new Date();
    const password = base32(randomBytes(15)).toLowerCase().match(/.{4}/g)!.join('-');
    const admin = await this.store.put({
      email,
      name,
      role,
      passwordHash: await hashPassword(password),
      sealedCodeKey: seal(key, this.secret()),
      lastCodeStep: 0,
      createdAt,
    });
    await this.store.endSessionsOf(admin.id);
    // Whoever shut themselves out with wrong tries gets back in this way.
    await this.store.forgetTries();
    await this.activity.note('Server', 'account-made', { detail: `${email} (${role})` });
    const entry = entryName(email, createdAt);
    return { password, entry, codeKey: base32(key), codeUrl: codeUrl(key, entry) };
  }

  /** For make-admin.ts: whether the phone got the right key. It opens nothing and uses no code up. */
  async isCodeOf(email: string, code: string): Promise<boolean> {
    const admin = await this.store.findByEmail(email);
    const key = admin && unseal(admin.sealedCodeKey, this.secret());
    return Boolean(key && matchingStep(key, code, Date.now()) !== undefined);
  }

  /** One answer for everything that is wrong, so that it does not tell which part was right. */
  async signIn(
    input: { email: string; password: string; code: string },
    ip = '',
  ): Promise<AdminSignIn> {
    const secret = this.secret();
    this.door.assertOpenTo(ip);
    const now = new Date();
    const admin = await this.store.findByEmail(input.email);
    const blockedFor = await this.door.enter(ip, admin);
    const rightPassword = await verifyPassword(input.password, admin?.passwordHash);
    const key = admin && unseal(admin.sealedCodeKey, secret);
    const step = key && matchingStep(key, input.code, now.getTime());
    if (!admin || !rightPassword || step === undefined) {
      const knewPassword = Boolean(admin && rightPassword);
      await this.door.wrong(ip, input.email, { knewPassword, blockedFor });
      throw new UnauthorizedException(WRONG);
    }
    if (!(await this.store.takeCode(admin.id, step, now))) {
      await this.door.wrong(ip, input.email, { knewPassword: true, blockedFor });
      throw new UnauthorizedException('This code was used already. Wait for the next one.');
    }
    await this.door.right(ip, admin);
    await this.activity.note(
      admin.name,
      'signed-in',
      ip ? { detail: `from ${networkOf(ip)}` } : {},
    );
    return this.openSession(admin);
  }

  private async openSession(admin: StoredAdmin): Promise<AdminSignIn> {
    const token = newToken();
    const now = Date.now();
    await this.store.addSession({
      tokenHash: hash(token),
      adminId: admin.id,
      lastUsedAt: new Date(now),
      expiresAt: new Date(now + SESSION_HOURS * HOUR_MS),
    });
    return { token, admin: toProfile(toCurrent(admin)) };
  }

  /** Asked at every call, so that a changed role or a removed account counts at once. */
  async whoIs(token: string): Promise<CurrentAdminUser | undefined> {
    this.secret();
    if (!token) return undefined;
    const now = new Date();
    const adminId = await this.store.touchSession(
      hash(token),
      now,
      new Date(now.getTime() - IDLE_MINUTES * MINUTE_MS),
    );
    const admin = adminId && (await this.store.findById(adminId));
    return admin ? toCurrent(admin) : undefined;
  }

  async signOut(token: string): Promise<void> {
    await this.store.endSession(hash(token));
  }

  async team() {
    return (await this.store.list()).map((admin) => ({
      ...toCurrent(admin),
      ...(admin.lastSignInAt ? { lastSignInAt: admin.lastSignInAt.toISOString() } : {}),
    }));
  }

  /** Not oneself: this way there is always a super admin left. */
  async remove(by: CurrentAdminUser, id: string): Promise<void> {
    if (by.id === id) throw new ConflictException('Another super admin has to do this for you');
    const admin = await this.store.findById(id);
    if (!admin) throw new NotFoundException('This person is not in the team');
    await this.store.remove(id);
    await this.store.endSessionsOf(id);
    await this.activity.note(by.name, 'removed', { detail: admin.email });
  }
}
