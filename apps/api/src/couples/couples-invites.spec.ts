import { BadRequestException, ConflictException, HttpException } from '@nestjs/common';

import { AuthRateLimiter } from '../auth/auth-rate-limiter';
import { AuthenticatedRequestUser } from '../auth/auth.types';
import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { InMemoryCouplesRepository } from './couples.repository';
import { CouplesService } from './couples.service';
import { formatInviteCode, INVITE_CODE_ALPHABET } from './invite-code';

describe('Standard partner invite & mutual approval flow', () => {
  const build = () => {
    process.env.PAIRING_CODE_SECRET = 'standard-invite-test-secret-key-32-chars';
    const usersRepository = new InMemoryUsersRepository();
    const couplesRepository = new InMemoryCouplesRepository();
    const usersService = new UsersService(usersRepository);
    const gateway = {
      broadcastInviteRequest: jest.fn(),
      broadcastInviteUpdated: jest.fn(),
      broadcastPartnerConnected: jest.fn(),
      closeCouple: jest.fn(),
      isUserOnline: jest.fn(() => true),
    };
    const limiter = new AuthRateLimiter();
    const service = new CouplesService(
      usersService,
      couplesRepository,
      undefined,
      gateway as never,
      limiter,
    );
    return { usersService, couplesRepository, gateway, limiter, service };
  };

  const makeUser = (usersService: UsersService, name: string, city: string) =>
    usersService.create({
      email: `${name.toLowerCase()}@example.test`,
      passwordHash: 'synthetic-hash',
      displayName: name,
      city,
    });

  const auth = (id: string): AuthenticatedRequestUser => ({ id, email: `${id}@example.test` });

  it('creates an 8-char unambiguous invite + 256-bit link token and completes mutual approval', async () => {
    const { service, usersService, gateway } = build();
    const priya = await makeUser(usersService, 'Priya', 'Mumbai');
    const rahul = await makeUser(usersService, 'Rahul', 'Delhi');

    const invite = await service.createInvite(auth(priya.id));
    expect(invite.inviteCode).toHaveLength(8);
    for (const ch of invite.inviteCode) {
      expect(INVITE_CODE_ALPHABET).toContain(ch);
    }
    expect(invite.displayCode).toBe(formatInviteCode(invite.inviteCode));
    expect(invite.inviteToken.length).toBeGreaterThanOrEqual(40);
    expect(invite.inviteUrl).toContain(encodeURIComponent(invite.inviteToken));

    // Preview via formatted code with spaces/dashes does not mutate state or leak private fields.
    const spaced = ` ${invite.inviteCode.slice(0, 4)} - ${invite.inviteCode.slice(4)} `;
    const preview = await service.previewInvite(auth(rahul.id), { code: spaced }, '10.0.0.1');
    expect(preview.owner).toEqual({
      displayName: 'Priya',
      city: 'Mumbai',
      avatarInitial: 'P',
    });
    expect(preview.owner).not.toHaveProperty('email');
    expect(preview.alreadyRequested).toBe(false);
    expect(await service.getMyCouple(auth(rahul.id))).toBeNull();

    // Request sends real-time event to owner with identical deterministic match code.
    const requested = await service.requestInvite(
      auth(rahul.id),
      { token: invite.inviteToken, source: 'link' },
      '10.0.0.1',
    );
    expect(requested.status).toBe('awaiting_approval');
    expect(requested.matchCode).toBe(preview.matchCode);
    expect(requested.matchEmoji).toBe(preview.matchEmoji);
    expect(gateway.broadcastInviteRequest).toHaveBeenCalledWith(
      priya.id,
      expect.objectContaining({
        userId: rahul.id,
        matchCode: preview.matchCode,
        matchEmoji: preview.matchEmoji,
        source: 'link',
      }),
    );

    // Joiner sees outgoing request when reloading state; owner sees pending request.
    const rahulState = await service.getInviteState(auth(rahul.id));
    expect(rahulState.outgoingRequest?.owner.displayName).toBe('Priya');
    expect(rahulState.couple).toBeNull();
    const priyaState = await service.getInviteState(auth(priya.id));
    expect(priyaState.couple?.pendingRequest?.userId).toBe(rahul.id);

    // Owner approves -> both users connected + secret hashes wiped + live event emitted to both.
    const connected = await service.approveInvite(auth(priya.id), rahul.id);
    expect(connected.status).toBe('connected');
    expect(connected.partner?.displayName).toBe('Rahul');
    expect(gateway.broadcastPartnerConnected).toHaveBeenCalledWith(
      [priya.id, rahul.id],
      expect.objectContaining({ coupleId: connected.id }),
    );
    expect((await usersService.findById(priya.id)).coupleId).toBe(connected.id);
    expect((await usersService.findById(rahul.id)).coupleId).toBe(connected.id);

    // Reusing the invite token or code fails uniformly.
    const stranger = await makeUser(usersService, 'Stranger', 'Pune');
    await expect(
      service.previewInvite(auth(stranger.id), { token: invite.inviteToken }, '10.0.0.2'),
    ).rejects.toThrow('This invite code or link is invalid or has expired.');
  });

  it('burns the invite when owner declines and prevents the declined user from re-requesting', async () => {
    const { service, usersService, gateway } = build();
    const priya = await makeUser(usersService, 'Priya', 'Mumbai');
    const stranger = await makeUser(usersService, 'Stranger', 'Pune');
    const invite = await service.createInvite(auth(priya.id));

    await service.requestInvite(auth(stranger.id), { token: invite.inviteToken });
    const declined = await service.declineInvite(auth(priya.id), stranger.id, true);
    expect(declined).toEqual({ status: 'declined', inviteBurned: true });
    expect(gateway.broadcastInviteUpdated).toHaveBeenCalledWith([priya.id, stranger.id], {
      status: 'declined',
      inviteId: invite.inviteId,
    });
    expect(await service.getMyCouple(auth(priya.id))).toBeNull();
    await expect(
      service.previewInvite(auth(stranger.id), { token: invite.inviteToken }),
    ).rejects.toThrow('This invite code or link is invalid or has expired.');
  });

  it('enforces uniform error messages, blocks second requester, and supports owner-with-pending joiner', async () => {
    const { service, usersService } = build();
    const priya = await makeUser(usersService, 'Priya', 'Mumbai');
    const rahul = await makeUser(usersService, 'Rahul', 'Delhi');
    const anika = await makeUser(usersService, 'Anika', 'Jaipur');

    await service.createInvite(auth(rahul.id));
    const priyaInvite = await service.createInvite(auth(priya.id));

    await expect(
      service.previewInvite(auth(priya.id), { code: priyaInvite.inviteCode }),
    ).rejects.toThrow('You cannot connect with your own invite.');
    await expect(service.previewInvite(auth(rahul.id), { code: '23456789' })).rejects.toBeInstanceOf(
      BadRequestException,
    );

    await service.requestInvite(auth(rahul.id), { code: priyaInvite.inviteCode });
    await expect(
      service.requestInvite(auth(anika.id), { code: priyaInvite.inviteCode }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Approving Rahul cleanly closes Rahul's unused pending invite first.
    const connected = await service.approveInvite(auth(priya.id), rahul.id);
    expect(connected.status).toBe('connected');
    expect((await usersService.findById(rahul.id)).coupleId).toBe(connected.id);
  });

  it('allows joiner to withdraw request and rate-limits invite creation & IP lookups', async () => {
    const { service, usersService } = build();
    const priya = await makeUser(usersService, 'Priya', 'Mumbai');
    const rahul = await makeUser(usersService, 'Rahul', 'Delhi');

    const invite = await service.createInvite(auth(priya.id));
    await service.requestInvite(auth(rahul.id), { code: invite.inviteCode }, '1.2.3.4');
    await expect(service.withdrawInviteRequest(auth(rahul.id))).resolves.toEqual({
      status: 'withdrawn',
    });
    expect((await service.getInviteState(auth(priya.id))).couple?.pendingRequest).toBeUndefined();

    // 4 more creates succeed (total 5), 6th hits 429.
    for (let i = 0; i < 4; i += 1) {
      await service.createInvite(auth(priya.id));
    }
    await expect(service.createInvite(auth(priya.id))).rejects.toBeInstanceOf(HttpException);

    // Different accounts from the same IP share the IP lookup limit (30/15m).
    for (let i = 0; i < 30; i += 1) {
      const bot = await makeUser(usersService, `Bot${i}`, 'Nowhere');
      await expect(
        service.previewInvite(auth(bot.id), { code: '23456789' }, '9.9.9.9'),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    const extra = await makeUser(usersService, 'BotExtra', 'Nowhere');
    await expect(
      service.previewInvite(auth(extra.id), { code: '23456789' }, '9.9.9.9'),
    ).rejects.toMatchObject({ status: 429 });
  });
});
