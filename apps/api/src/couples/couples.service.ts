import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { createHmac, randomInt, randomUUID } from 'node:crypto';

import { AuthRateLimiter } from '../auth/auth-rate-limiter';
import { AuthenticatedRequestUser } from '../auth/auth.types';
import { MessagesGateway } from '../messages/messages.gateway';
import { NotificationsService } from '../notifications/notifications.service';
import { type LivingRoomId } from '../users/rooms';
import { UsersService } from '../users/users.service';
import { type AvatarLook } from '../users/wardrobe';
import { CoupleInviteKind, CoupleStatus, InviteSource } from './couple.schema';
import {
  COUPLES_REPOSITORY,
  CouplesRepository,
  isDuplicateKeyError,
  StoredCouple,
} from './couples.repository';
import {
  buildInviteUrl,
  createInviteCode,
  createInviteToken,
  deriveMatchVerification,
  formatInviteCode,
  isValidInviteCode,
  isValidInviteToken,
  MAX_INVITE_FAILED_ATTEMPTS,
  normalizeInviteCode,
} from './invite-code';

const PAIRING_CODE_TTL_MS = 15 * 60 * 1000;
const JOIN_REQUEST_TTL_MS = 5 * 60 * 1000;
const PAIRING_ATTEMPTS = 10;
const INVITE_IP_ATTEMPTS = 30;
const INVITE_CREATE_LIMIT = 5;
const INVITE_CREATE_WINDOW_MS = 10 * 60 * 1000;
const UNIFORM_INVITE_ERROR = 'This invite code or link is invalid or has expired.';

export interface PublicCouple {
  id: string;
  status: CoupleStatus;
  memberCount: number;
  connectedAt?: string;
  partner?: CouplePartnerSummary;
  inviteKind?: CoupleInviteKind;
  expiresAt?: string;
  failedAttemptsRemaining?: number;
  pendingRequest?: PendingInviteRequestSummary;
}

export interface PendingInviteRequestSummary {
  inviteId: string;
  userId: string;
  displayName: string;
  city: string;
  avatarInitial: string;
  matchCode: string;
  matchEmoji: string;
  source: InviteSource;
  requestedAt: string;
  expiresAt: string;
}

export interface OutgoingInviteRequestSummary {
  inviteId: string;
  owner: {
    displayName: string;
    city: string;
    avatarInitial: string;
  };
  matchCode: string;
  matchEmoji: string;
  source: InviteSource;
  requestedAt: string;
  expiresAt: string;
}

export interface InviteStatePayload {
  couple: PublicCouple | null;
  outgoingRequest: OutgoingInviteRequestSummary | null;
  attemptsRemaining: number;
}

export interface CouplePartnerSummary {
  id: string;
  displayName: string;
  city: string;
  relationshipStartDate?: string;
  avatarLook?: AvatarLook;
  characterId?: string;
  outfitId?: string;
  livingRoomId?: LivingRoomId;
  sharedMood?: string;
  online?: boolean;
}

export interface InviteLookupInput {
  code?: string;
  token?: string;
  source?: InviteSource;
}

function pairingSecret(): string {
  const configured = process.env.PAIRING_CODE_SECRET?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('PAIRING_CODE_SECRET is required in production');
  }
  return process.env.AUTH_JWT_SECRET?.trim() || 'twohearts-development-only-pairing-secret';
}

function hashPairingCode(pairingCode: string): string {
  return createHmac('sha256', pairingSecret()).update(pairingCode).digest('hex');
}

function hashInviteToken(token: string): string {
  return createHmac('sha256', pairingSecret()).update(`invite-token:${token}`).digest('hex');
}

function createPairingCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

function avatarInitialOf(name: string): string {
  return Array.from(name.trim())[0]?.toUpperCase() ?? '?';
}

type UnpairedListener = (coupleId: string) => Promise<void> | void;

@Injectable()
export class CouplesService {
  private readonly unpairedListeners: UnpairedListener[] = [];

  constructor(
    @Inject(forwardRef(() => UsersService))
    private readonly usersService: UsersService,
    @Inject(COUPLES_REPOSITORY) private readonly repository: CouplesRepository,
    @Optional()
    @Inject(forwardRef(() => NotificationsService))
    private readonly notifications?: NotificationsService,
    @Optional()
    @Inject(forwardRef(() => MessagesGateway))
    private readonly gateway?: MessagesGateway,
    @Optional() private readonly limiter: AuthRateLimiter = new AuthRateLimiter(),
  ) {}

  async generatePairingCode(currentUser: AuthenticatedRequestUser) {
    const user = await this.usersService.findById(currentUser.id);
    const active = await this.repository.findActiveByUserId(user.id);
    if (active?.status === 'connected') {
      throw new ConflictException('This account is already paired');
    }
    const expiresAt = new Date(Date.now() + PAIRING_CODE_TTL_MS);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const pairingCode = createPairingCode();
      const codeHash = hashPairingCode(pairingCode);
      if (await this.repository.findByPairingCodeHash(codeHash)) continue;
      try {
        const couple = active
          ? await this.repository.rotatePairingCode(active.id, codeHash, expiresAt, new Date(), {
              inviteKind: 'legacy',
            })
          : await this.repository.createPending({
              ownerUserId: user.id,
              inviteKind: 'legacy',
              pairingCodeHash: codeHash,
              pairingCodeExpiresAt: expiresAt,
            });
        if (!couple) throw new ConflictException('Pairing code could not be created');
        if (user.coupleId !== couple.id) {
          await this.usersService.updateById(user.id, { coupleId: couple.id });
        }
        return {
          pairingCode,
          expiresAt: couple.pairingCodeExpiresAt.toISOString(),
          status: couple.status,
        };
      } catch (error) {
        if (isDuplicateKeyError(error)) continue;
        throw error;
      }
    }
    throw new ConflictException('Pairing code could not be created');
  }

  async createInvite(currentUser: AuthenticatedRequestUser) {
    const user = await this.usersService.findById(currentUser.id);
    const active = await this.repository.findActiveByUserId(user.id);
    if (active?.status === 'connected') {
      throw new ConflictException('This account is already paired');
    }
    this.limiter.check(`invite-create:${user.id}`, INVITE_CREATE_LIMIT, INVITE_CREATE_WINDOW_MS);

    const previousRequesterId =
      active?.joinRequest && active.joinRequest.expiresAt.getTime() > Date.now()
        ? active.joinRequest.userId
        : undefined;
    const expiresAt = new Date(Date.now() + PAIRING_CODE_TTL_MS);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const inviteCode = createInviteCode();
      const inviteToken = createInviteToken();
      const codeHash = hashPairingCode(inviteCode);
      const tokenHash = hashInviteToken(inviteToken);
      try {
        const couple = active
          ? await this.repository.rotatePairingCode(active.id, codeHash, expiresAt, new Date(), {
              inviteKind: 'standard',
              inviteTokenHash: tokenHash,
            })
          : await this.repository.createPending({
              ownerUserId: user.id,
              inviteKind: 'standard',
              pairingCodeHash: codeHash,
              inviteTokenHash: tokenHash,
              pairingCodeExpiresAt: expiresAt,
            });
        if (!couple) throw new ConflictException('Invite could not be created');
        if (user.coupleId !== couple.id) {
          await this.usersService.updateById(user.id, { coupleId: couple.id });
        }
        if (previousRequesterId) {
          this.gateway?.broadcastInviteUpdated?.([previousRequesterId], {
            status: 'cancelled',
            inviteId: couple.id,
          });
        }
        return {
          inviteId: couple.id,
          inviteCode,
          displayCode: formatInviteCode(inviteCode),
          inviteToken,
          inviteUrl: buildInviteUrl(inviteToken),
          expiresAt: couple.pairingCodeExpiresAt.toISOString(),
          ttlSeconds: Math.round(PAIRING_CODE_TTL_MS / 1000),
          status: couple.status,
          failedAttemptsRemaining: MAX_INVITE_FAILED_ATTEMPTS,
        };
      } catch (error) {
        if (isDuplicateKeyError(error)) {
          // Concurrent createPending for the same owner: re-read active and rotate.
          const latest = await this.repository.findActiveByUserId(user.id);
          if (latest?.status === 'connected') {
            throw new ConflictException('This account is already paired');
          }
          if (latest?.status === 'pending') {
            const rotated = await this.repository.rotatePairingCode(
              latest.id,
              codeHash,
              expiresAt,
              new Date(),
              { inviteKind: 'standard', inviteTokenHash: tokenHash },
            );
            if (rotated) {
              if (user.coupleId !== rotated.id) {
                await this.usersService.updateById(user.id, { coupleId: rotated.id });
              }
              if (previousRequesterId) {
                this.gateway?.broadcastInviteUpdated?.([previousRequesterId], {
                  status: 'cancelled',
                  inviteId: rotated.id,
                });
              }
              return {
                inviteId: rotated.id,
                inviteCode,
                displayCode: formatInviteCode(inviteCode),
                inviteToken,
                inviteUrl: buildInviteUrl(inviteToken),
                expiresAt: rotated.pairingCodeExpiresAt.toISOString(),
                ttlSeconds: Math.round(PAIRING_CODE_TTL_MS / 1000),
                status: rotated.status,
                failedAttemptsRemaining: MAX_INVITE_FAILED_ATTEMPTS,
              };
            }
          }
          continue;
        }
        throw error;
      }
    }
    throw new ConflictException('Invite could not be created');
  }

  async connect(currentUser: AuthenticatedRequestUser, pairingCode: string): Promise<PublicCouple> {
    const joiner = await this.usersService.findById(currentUser.id);
    const joinerCouple = await this.repository.findActiveByUserId(joiner.id);
    if (joinerCouple?.status === 'connected') {
      throw new ConflictException('This account is already paired');
    }

    this.limiter.check(`pair:${joiner.id}`, PAIRING_ATTEMPTS, PAIRING_CODE_TTL_MS);
    const codeHash = hashPairingCode(pairingCode);
    const candidate = await this.repository.findByPairingCodeHash(codeHash);
    if (!candidate) throw new BadRequestException('Invalid pairing code');
    if (candidate.status !== 'pending' || candidate.pairingCodeConsumedAt) {
      throw new ConflictException('This pairing code has already been used');
    }
    if (candidate.pairingCodeExpiresAt.getTime() <= Date.now()) {
      throw new BadRequestException('This pairing code has expired');
    }
    if (candidate.createdByUserId === joiner.id) {
      throw new BadRequestException('You cannot pair an account with itself');
    }

    const owner = await this.usersService.findById(candidate.createdByUserId);
    const ownerCouple = await this.repository.findActiveByUserId(owner.id);
    if (ownerCouple && ownerCouple.id !== candidate.id) {
      throw new ConflictException('The pairing owner is already paired');
    }

    if (joinerCouple && joinerCouple.id !== candidate.id) {
      const latestJoinerCouple = await this.repository.findById(joinerCouple.id);
      if (latestJoinerCouple?.status === 'pending') {
        await this.repository.markUnpaired(joinerCouple.id, new Date());
      }
    }

    const connected = await this.repository.consumePairingCode(codeHash, joiner.id, new Date());
    if (!connected) {
      throw new ConflictException('This pairing code was already used or is no longer available');
    }
    await this.usersService.updateById(owner.id, { coupleId: connected.id });
    await this.usersService.updateById(joiner.id, { coupleId: connected.id });
    this.gateway?.broadcastPartnerConnected?.([owner.id, joiner.id], {
      coupleId: connected.id,
      ...(connected.connectedAt ? { connectedAt: connected.connectedAt.toISOString() } : {}),
    });
    return this.toPublicCouple(connected, joiner.id);
  }

  private async resolvePendingInvite(
    joinerId: string,
    input: InviteLookupInput,
    clientIp?: string,
  ): Promise<{ candidate: StoredCouple; source: InviteSource }> {
    const joinerCouple = await this.repository.findActiveByUserId(joinerId);
    if (joinerCouple?.status === 'connected') {
      throw new ConflictException('This account is already paired');
    }

    this.limiter.check(`pair:${joinerId}`, PAIRING_ATTEMPTS, PAIRING_CODE_TTL_MS);
    if (clientIp) {
      this.limiter.check(`pair-ip:${clientIp}`, INVITE_IP_ATTEMPTS, PAIRING_CODE_TTL_MS);
    }

    const hasToken = typeof input.token === 'string' && input.token.trim().length > 0;
    const rawCode = typeof input.code === 'string' ? normalizeInviteCode(input.code) : '';
    const hasCode = rawCode.length > 0;

    if (!hasToken && !hasCode) {
      throw new BadRequestException(UNIFORM_INVITE_ERROR);
    }

    let candidate: StoredCouple | undefined;
    let detectedSource: InviteSource = input.source ?? (hasToken ? 'link' : 'code');

    if (hasToken) {
      const token = input.token!.trim();
      if (!isValidInviteToken(token)) throw new BadRequestException(UNIFORM_INVITE_ERROR);
      candidate = await this.repository.findByInviteTokenHash(hashInviteToken(token));
      if (!input.source) detectedSource = 'link';
    } else {
      if (!isValidInviteCode(rawCode)) throw new BadRequestException(UNIFORM_INVITE_ERROR);
      candidate = await this.repository.findByPairingCodeHash(hashPairingCode(rawCode));
      if (!input.source) detectedSource = 'code';
    }

    if (!candidate || candidate.status !== 'pending' || candidate.pairingCodeConsumedAt) {
      throw new BadRequestException(UNIFORM_INVITE_ERROR);
    }
    if (candidate.pairingCodeExpiresAt.getTime() <= Date.now()) {
      throw new BadRequestException(UNIFORM_INVITE_ERROR);
    }
    if (candidate.createdByUserId === joinerId) {
      throw new BadRequestException('You cannot connect with your own invite.');
    }
    if (candidate.declinedUserIds.includes(joinerId)) {
      throw new BadRequestException(UNIFORM_INVITE_ERROR);
    }

    const ownerCouple = await this.repository.findActiveByUserId(candidate.createdByUserId);
    if (ownerCouple && ownerCouple.id !== candidate.id) {
      throw new BadRequestException(UNIFORM_INVITE_ERROR);
    }

    return { candidate, source: detectedSource };
  }

  async previewInvite(
    currentUser: AuthenticatedRequestUser,
    input: InviteLookupInput,
    clientIp?: string,
  ) {
    const { candidate, source } = await this.resolvePendingInvite(currentUser.id, input, clientIp);
    const owner = await this.usersService.findById(candidate.createdByUserId);
    const { matchCode, matchEmoji } = deriveMatchVerification(
      pairingSecret(),
      candidate.id,
      currentUser.id,
    );
    const alreadyRequested =
      candidate.joinRequest?.userId === currentUser.id &&
      candidate.joinRequest.expiresAt.getTime() > Date.now();
    return {
      inviteId: candidate.id,
      owner: {
        displayName: owner.displayName,
        city: owner.city,
        avatarInitial: avatarInitialOf(owner.displayName),
      },
      matchCode,
      matchEmoji,
      source,
      expiresAt: candidate.pairingCodeExpiresAt.toISOString(),
      alreadyRequested,
      attemptsRemaining: this.limiter.remaining(`pair:${currentUser.id}`, PAIRING_ATTEMPTS),
    };
  }

  async requestInvite(
    currentUser: AuthenticatedRequestUser,
    input: InviteLookupInput,
    clientIp?: string,
  ) {
    const { candidate, source } = await this.resolvePendingInvite(currentUser.id, input, clientIp);
    const now = new Date();
    const joiner = await this.usersService.findById(currentUser.id);
    const owner = await this.usersService.findById(candidate.createdByUserId);
    const { matchCode, matchEmoji } = deriveMatchVerification(
      pairingSecret(),
      candidate.id,
      joiner.id,
    );
    const requestExpiresAt = new Date(
      Math.min(candidate.pairingCodeExpiresAt.getTime(), now.getTime() + JOIN_REQUEST_TTL_MS),
    );
    const updated = await this.repository.setJoinRequest(
      candidate.id,
      {
        userId: joiner.id,
        requestedAt: now,
        matchCode,
        matchEmoji,
        source,
        expiresAt: requestExpiresAt,
      },
      now,
    );
    if (!updated) {
      throw new ConflictException(
        'This invite already has a pending request. Ask your partner to refresh their code.',
      );
    }

    const requestSummary: PendingInviteRequestSummary = {
      inviteId: updated.id,
      userId: joiner.id,
      displayName: joiner.displayName,
      city: joiner.city,
      avatarInitial: avatarInitialOf(joiner.displayName),
      matchCode,
      matchEmoji,
      source,
      requestedAt: now.toISOString(),
      expiresAt: requestExpiresAt.toISOString(),
    };
    this.gateway?.broadcastInviteRequest?.(owner.id, requestSummary);
    if (this.notifications) {
      try {
        const created = await this.notifications.notifyInviteRequest({
          recipientUserId: owner.id,
          actorUserId: joiner.id,
          coupleId: updated.id,
          matchCode,
          matchEmoji,
        });
        if (created.created) {
          this.gateway?.broadcastNotification(owner.id, {
            notification: created.notification,
            unreadCount: created.unreadCount,
          });
        }
      } catch {
        // Keep live socket request delivery working even if inbox persistence fails.
      }
    }

    return {
      inviteId: updated.id,
      status: 'awaiting_approval' as const,
      owner: {
        displayName: owner.displayName,
        city: owner.city,
        avatarInitial: avatarInitialOf(owner.displayName),
      },
      matchCode,
      matchEmoji,
      source,
      requestedAt: now.toISOString(),
      expiresAt: requestExpiresAt.toISOString(),
    };
  }

  async approveInvite(
    currentUser: AuthenticatedRequestUser,
    requesterUserId: string,
  ): Promise<PublicCouple> {
    const owner = await this.usersService.findById(currentUser.id);
    const active = await this.repository.findActiveByUserId(owner.id);
    if (!active || active.status !== 'pending' || active.createdByUserId !== owner.id) {
      throw new NotFoundException('No active invite found');
    }
    if (!active.joinRequest || active.joinRequest.userId !== requesterUserId) {
      throw new BadRequestException('This partner request is no longer active');
    }
    if (active.joinRequest.expiresAt.getTime() <= Date.now()) {
      throw new BadRequestException('This partner request has expired');
    }

    const joiner = await this.usersService.findById(requesterUserId);
    const joinerCouple = await this.repository.findActiveByUserId(joiner.id);
    if (joinerCouple?.status === 'connected') {
      throw new ConflictException('This person is already connected with a partner');
    }
    if (joinerCouple && joinerCouple.id !== active.id && joinerCouple.status === 'pending') {
      await this.repository.markUnpaired(joinerCouple.id, new Date());
    }

    const connected = await this.repository.approveJoinRequest(
      active.id,
      owner.id,
      joiner.id,
      new Date(),
    );
    if (!connected) {
      throw new ConflictException('This partner request is no longer available');
    }

    await this.usersService.updateById(owner.id, { coupleId: connected.id });
    await this.usersService.updateById(joiner.id, { coupleId: connected.id });
    this.gateway?.broadcastPartnerConnected?.([owner.id, joiner.id], {
      coupleId: connected.id,
      ...(connected.connectedAt ? { connectedAt: connected.connectedAt.toISOString() } : {}),
    });

    if (this.notifications) {
      try {
        const created = await this.notifications.notifyPartnerConnected({
          recipientUserId: joiner.id,
          actorUserId: owner.id,
          coupleId: connected.id,
        });
        if (created.created) {
          this.gateway?.broadcastNotification(joiner.id, {
            notification: created.notification,
            unreadCount: created.unreadCount,
          });
        }
      } catch {
        // Pairing stays successful even if notification creation fails.
      }
    }

    return this.toPublicCouple(connected, owner.id);
  }

  async declineInvite(
    currentUser: AuthenticatedRequestUser,
    requesterUserId: string,
    burnInvite = true,
  ): Promise<{ status: 'declined'; inviteBurned: boolean }> {
    const active = await this.repository.findActiveByUserId(currentUser.id);
    if (!active || active.status !== 'pending' || active.createdByUserId !== currentUser.id) {
      throw new NotFoundException('No active invite found');
    }
    if (active.joinRequest?.userId !== requesterUserId) {
      throw new BadRequestException('This partner request is no longer active');
    }

    let shouldBurn = burnInvite;
    const now = new Date();
    const updated = await this.repository.clearJoinRequest(
      active.id,
      requesterUserId,
      { addDeclined: true, burnInvite },
      now,
    );
    if (!updated) throw new ConflictException('Unable to update invite request');

    if (!burnInvite) {
      const outcome = await this.repository.incrementFailedAttempts(
        active.id,
        MAX_INVITE_FAILED_ATTEMPTS,
        now,
      );
      shouldBurn = outcome.burned;
    }
    if (shouldBurn) {
      await this.usersService.updateById(currentUser.id, { coupleId: undefined });
    }

    this.gateway?.broadcastInviteUpdated?.([currentUser.id, requesterUserId], {
      status: 'declined',
      inviteId: active.id,
    });
    return { status: 'declined', inviteBurned: shouldBurn };
  }

  async withdrawInviteRequest(
    currentUser: AuthenticatedRequestUser,
  ): Promise<{ status: 'withdrawn' }> {
    const pending = await this.repository.findPendingByJoinRequestUserId(currentUser.id);
    if (!pending) return { status: 'withdrawn' };
    await this.repository.clearJoinRequest(pending.id, currentUser.id, {}, new Date());
    this.gateway?.broadcastInviteUpdated?.([pending.createdByUserId, currentUser.id], {
      status: 'withdrawn',
      inviteId: pending.id,
    });
    return { status: 'withdrawn' };
  }

  async cancelInvite(currentUser: AuthenticatedRequestUser): Promise<{ status: 'cancelled' }> {
    const active = await this.repository.findActiveByUserId(currentUser.id);
    if (!active || active.status !== 'pending') {
      throw new NotFoundException('No pending invite found');
    }
    const requesterId =
      active.joinRequest && active.joinRequest.expiresAt.getTime() > Date.now()
        ? active.joinRequest.userId
        : undefined;
    await this.repository.markUnpaired(active.id, new Date());
    await this.usersService.updateById(currentUser.id, { coupleId: undefined });
    this.gateway?.broadcastInviteUpdated?.(
      requesterId ? [currentUser.id, requesterId] : [currentUser.id],
      { status: 'cancelled', inviteId: active.id },
    );
    return { status: 'cancelled' };
  }

  async getInviteState(currentUser: AuthenticatedRequestUser): Promise<InviteStatePayload> {
    const couple = await this.getMyCouple(currentUser);
    let outgoingRequest: OutgoingInviteRequestSummary | null = null;
    if (couple?.status !== 'connected') {
      const target = await this.repository.findPendingByJoinRequestUserId(currentUser.id);
      if (target?.joinRequest) {
        const owner = await this.usersService.findById(target.createdByUserId);
        outgoingRequest = {
          inviteId: target.id,
          owner: {
            displayName: owner.displayName,
            city: owner.city,
            avatarInitial: avatarInitialOf(owner.displayName),
          },
          matchCode: target.joinRequest.matchCode,
          matchEmoji: target.joinRequest.matchEmoji,
          source: target.joinRequest.source,
          requestedAt: target.joinRequest.requestedAt.toISOString(),
          expiresAt: target.joinRequest.expiresAt.toISOString(),
        };
      }
    }
    return {
      couple,
      outgoingRequest,
      attemptsRemaining: this.limiter.remaining(`pair:${currentUser.id}`, PAIRING_ATTEMPTS),
    };
  }

  async getMyCouple(currentUser: AuthenticatedRequestUser): Promise<PublicCouple | null> {
    const couple = await this.repository.findActiveByUserId(currentUser.id);
    if (!couple) return null;
    if (couple.status === 'pending' && couple.pairingCodeExpiresAt.getTime() <= Date.now()) {
      return null;
    }
    return this.toPublicCouple(couple, currentUser.id);
  }

  /** Lets other modules clean up after a couple without this one knowing about them. */
  onUnpaired(listener: UnpairedListener): void {
    this.unpairedListeners.push(listener);
  }

  async unpair(currentUser: AuthenticatedRequestUser): Promise<{ status: 'unpaired' }> {
    const couple = await this.repository.findActiveByUserId(currentUser.id);
    if (!couple) throw new NotFoundException('No active couple connection found');
    const memberIds = [...couple.userIds];
    await this.repository.markUnpaired(couple.id, new Date());
    // Straight after the record changes, and before anything that could fail: from here on no
    // phone may hear the other one.
    this.gateway?.closeCouple(couple.id, memberIds);
    await Promise.allSettled(this.unpairedListeners.map(async (listener) => listener(couple.id)));
    await Promise.all(
      memberIds.map((id) => this.usersService.updateById(id, { coupleId: undefined })),
    );
    return { status: 'unpaired' };
  }

  async sendInteraction(
    currentUser: AuthenticatedRequestUser,
    kind: 'flower' | 'hug' | 'makeup',
    message?: string,
  ) {
    const couple = await this.getMyCouple(currentUser);
    if (!couple || couple.status !== 'connected' || !couple.partner) {
      throw new ForbiddenException('Connect with a partner first');
    }
    const sender = await this.usersService.findById(currentUser.id);
    const createdAt = new Date().toISOString();
    const interactionId = randomUUID();
    const payload = {
      interactionId,
      senderUserId: currentUser.id,
      senderName: sender.displayName,
      kind,
      ...(message ? { message } : {}),
      createdAt,
    };
    this.gateway?.broadcastCoupleInteraction(couple.id, payload);
    if (this.notifications) {
      try {
        const created = await this.notifications.notifyCoupleInteraction({
          recipientUserId: couple.partner.id,
          actorUserId: currentUser.id,
          coupleId: couple.id,
          interactionKind: kind,
          message,
        });
        if (created.created) {
          this.gateway?.broadcastNotification(couple.partner.id, {
            notification: created.notification,
            unreadCount: created.unreadCount,
          });
        }
        const pose =
          kind === 'flower' ? 'HappyMakeUp' : kind === 'makeup' ? 'HappyMakeUp' : 'MissingPouting';
        await this.notifications.sendMoodCard(couple.partner.id, {
          eventId: created.eventId,
          senderName: created.actorName,
          avatarLook: sender.avatarLook,
          mood: kind === 'hug' ? 'loved' : kind === 'flower' ? 'romantic' : 'calm',
          pose,
          message: created.body,
          actionType: kind,
        });
      } catch {
        // Keep interaction responsive even if push delivery fails.
      }
    }
    return payload;
  }

  private async toPublicCouple(couple: StoredCouple, currentUserId: string): Promise<PublicCouple> {
    const partnerId = couple.userIds.find((userId) => userId !== currentUserId);
    const partnerUser = partnerId ? await this.usersService.findById(partnerId) : undefined;
    const partner: CouplePartnerSummary | undefined = partnerUser
      ? {
          id: partnerUser.id,
          displayName: partnerUser.displayName,
          city: partnerUser.city,
          ...(partnerUser.avatarLook ? { avatarLook: partnerUser.avatarLook } : {}),
          ...(partnerUser.characterId ? { characterId: partnerUser.characterId } : {}),
          ...(partnerUser.outfitId ? { outfitId: partnerUser.outfitId } : {}),
          ...(partnerUser.livingRoomId ? { livingRoomId: partnerUser.livingRoomId } : {}),
          ...(partnerUser.relationshipStartDate
            ? { relationshipStartDate: partnerUser.relationshipStartDate }
            : {}),
          ...(partnerUser.shareMood && partnerUser.mood ? { sharedMood: partnerUser.mood } : {}),
          ...(this.gateway ? { online: this.gateway.isUserOnline(partnerUser.id) } : {}),
        }
      : undefined;

    let pendingRequest: PendingInviteRequestSummary | undefined;
    if (
      couple.status === 'pending' &&
      couple.createdByUserId === currentUserId &&
      couple.joinRequest &&
      couple.joinRequest.expiresAt.getTime() > Date.now()
    ) {
      const requester = await this.usersService.findById(couple.joinRequest.userId);
      pendingRequest = {
        inviteId: couple.id,
        userId: requester.id,
        displayName: requester.displayName,
        city: requester.city,
        avatarInitial: avatarInitialOf(requester.displayName),
        matchCode: couple.joinRequest.matchCode,
        matchEmoji: couple.joinRequest.matchEmoji,
        source: couple.joinRequest.source,
        requestedAt: couple.joinRequest.requestedAt.toISOString(),
        expiresAt: couple.joinRequest.expiresAt.toISOString(),
      };
    }

    return {
      id: couple.id,
      status: couple.status,
      memberCount: couple.userIds.length,
      ...(couple.connectedAt ? { connectedAt: couple.connectedAt.toISOString() } : {}),
      ...(partner ? { partner } : {}),
      ...(couple.status === 'pending'
        ? {
            inviteKind: couple.inviteKind,
            expiresAt: couple.pairingCodeExpiresAt.toISOString(),
            failedAttemptsRemaining: Math.max(
              0,
              MAX_INVITE_FAILED_ATTEMPTS - couple.inviteFailedAttempts,
            ),
            ...(pendingRequest ? { pendingRequest } : {}),
          }
        : {}),
    };
  }
}
