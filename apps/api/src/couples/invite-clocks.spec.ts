import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { InMemoryBlocksRepository } from '../safety/blocks.repository';
import { InMemoryCouplesRepository } from './couples.repository';
import { CouplesService } from './couples.service';

const auth = (id: string) => ({ id, email: `${id}@example.test` });

async function build() {
  process.env.PAIRING_CODE_SECRET = 'synthetic-pairing-secret-of-32-chars';
  const users = new UsersService(new InMemoryUsersRepository());
  const blocks = new InMemoryBlocksRepository();
  const gateway = {
    broadcastInviteRequest: jest.fn(),
    broadcastInviteUpdated: jest.fn(),
    broadcastPartnerConnected: jest.fn(),
    broadcastNotification: jest.fn(),
    broadcastNotificationRead: jest.fn(),
    closeCouple: jest.fn(),
    isUserOnline: jest.fn(() => true),
  };
  const notifications = {
    notifyInviteRequest: jest.fn(async () => ({ created: true, unreadCount: 1 })),
    notifyPartnerConnected: jest.fn(async () => ({ created: true, unreadCount: 1 })),
    alertInviteRequest: jest.fn(async () => true),
    alertConnected: jest.fn(async () => true),
    settleInvite: jest.fn(async () => ({ unreadCount: 0 })),
    withdrawPush: jest.fn(async () => true),
  };
  const couples = new CouplesService(
    users,
    new InMemoryCouplesRepository(),
    notifications as never,
    gateway as never,
    undefined,
    blocks,
  );
  const person = async (displayName: string) =>
    auth(
      (
        await users.create({
          email: `${displayName}@example.test`,
          passwordHash: 'synthetic',
          displayName,
          city: '',
        })
      ).id,
    );
  return { users, blocks, gateway, notifications, couples, person };
}

describe('the clocks of an invite', () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-27T09:00:00.000Z') }));
  afterEach(() => jest.useRealTimers());
  const at = (time: string, day = 27) =>
    jest.setSystemTime(new Date(`2026-12-${day}T${time}.000Z`));

  it('gives a code from 09:00, used at 09:14, until 11:14 for the answer', async () => {
    const t = await build();
    const [priya, aarav] = [await t.person('Priya'), await t.person('Aarav')];
    const invite = await t.couples.createInvite(priya);
    // An older app counts down only this one.
    expect(invite.expiresAt).toBe('2026-12-27T09:15:00.000Z');
    expect(invite.linkExpiresAt).toBe('2026-12-28T09:00:00.000Z');
    at('09:14:00');
    const asked = await t.couples.requestInvite(aarav, { code: invite.inviteCode });
    expect(asked.expiresAt).toBe('2026-12-27T11:14:00.000Z');
    expect(t.notifications.alertInviteRequest).toHaveBeenCalledTimes(1);
    at('11:13:59');
    expect((await t.couples.getInviteState(priya)).couple?.pendingRequest?.displayName).toBe(
      'Aarav',
    );
    expect((await t.couples.approveInvite(priya, aarav.id)).status).toBe('connected');
    expect(t.notifications.settleInvite).toHaveBeenCalledWith(priya.id, expect.any(String));
    expect(t.notifications.alertConnected).toHaveBeenCalledWith(aarav.id, expect.any(String));
  });

  it('ends the request at its own time, to the second', async () => {
    const t = await build();
    const [priya, aarav] = [await t.person('Priya'), await t.person('Aarav')];
    const invite = await t.couples.createInvite(priya);
    at('09:14:00');
    await t.couples.requestInvite(aarav, { code: invite.inviteCode });
    at('11:14:00');
    await expect(t.couples.approveInvite(priya, aarav.id)).rejects.toThrow();
  });

  it('stops the code after 15 minutes and lets the link wait over night', async () => {
    const t = await build();
    const [priya, aarav] = [await t.person('Priya'), await t.person('Aarav')];
    const invite = await t.couples.createInvite(priya);
    at('09:15:00');
    await expect(t.couples.previewInvite(aarav, { code: invite.inviteCode })).rejects.toThrow();
    at('08:59:59', 28);
    expect((await t.couples.getMyCouple(priya))?.expiresAt).toBe('2026-12-28T09:00:00.000Z');
    const asked = await t.couples.requestInvite(aarav, {
      token: invite.inviteToken,
      source: 'link',
    });
    expect(asked.expiresAt).toBe('2026-12-28T10:59:59.000Z');
    // The invite itself is over by now; the request made in time is not.
    at('10:59:58', 28);
    expect((await t.couples.approveInvite(priya, aarav.id)).status).toBe('connected');
  });

  it('refuses the link after 24 hours, and one that was cancelled or replaced at once', async () => {
    const t = await build();
    const [priya, aarav] = [await t.person('Priya'), await t.person('Aarav')];
    const old = await t.couples.createInvite(priya);
    const fresh = await t.couples.createInvite(priya);
    const open = (token: string) => t.couples.previewInvite(aarav, { token, source: 'link' });
    await expect(open(old.inviteToken)).rejects.toThrow();
    await expect(open(fresh.inviteToken)).resolves.toMatchObject({ source: 'link' });
    await t.couples.cancelInvite(priya);
    await expect(open(fresh.inviteToken)).rejects.toThrow();
    const last = await t.couples.createInvite(priya);
    at('09:00:00', 28);
    await expect(open(last.inviteToken)).rejects.toThrow();
  });

  it('keeps the first request when the button is tapped again', async () => {
    const t = await build();
    const [priya, aarav] = [await t.person('Priya'), await t.person('Aarav')];
    const { inviteCode: code } = await t.couples.createInvite(priya);
    const first = await t.couples.requestInvite(aarav, { code });
    at('09:05:00');
    expect((await t.couples.requestInvite(aarav, { code })).expiresAt).toBe(first.expiresAt);
    expect(t.notifications.alertInviteRequest).toHaveBeenCalledTimes(1);
  });

  it('lets one of two approvals win, and drops what the winner asked elsewhere', async () => {
    const t = await build();
    const [priya, aarav, meera] = [
      await t.person('Priya'),
      await t.person('Aarav'),
      await t.person('Meera'),
    ];
    const invite = await t.couples.createInvite(priya);
    await t.couples.requestInvite(aarav, { code: invite.inviteCode });
    // Aarav has an invite of his own out, with Meera waiting on it.
    const his = await t.couples.createInvite(aarav);
    await t.couples.requestInvite(meera, { code: his.inviteCode });
    const both = await Promise.allSettled([
      t.couples.approveInvite(priya, aarav.id),
      t.couples.approveInvite(priya, aarav.id),
    ]);
    expect(both.filter(({ status }) => status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
    expect(t.gateway.broadcastInviteUpdated).toHaveBeenCalledWith(
      [meera.id],
      expect.objectContaining({ status: 'cancelled' }),
    );
    await expect(t.couples.approveInvite(aarav, meera.id)).rejects.toThrow();
    expect((await t.couples.getInviteState(meera)).outgoingRequest).toBeNull();
  });

  it('answers a blocked person exactly as it answers a wrong code', async () => {
    const t = await build();
    const [priya, aarav] = [await t.person('Priya'), await t.person('Aarav')];
    const { inviteCode: code } = await t.couples.createInvite(priya);
    const words = (code: string) =>
      t.couples.previewInvite(aarav, { code }).then(
        () => 'open',
        (error: Error) => error.message,
      );
    expect(await words(code)).toBe('open');
    await t.blocks.add(priya.id, aarav.id, new Date());
    expect(await words(code)).toBe(await words('ABCDEFGH'));
    await expect(t.couples.requestInvite(aarav, { code })).rejects.toThrow();
  });
});
