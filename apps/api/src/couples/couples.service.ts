import { type LivingRoomId } from '../users/rooms';
import { type AvatarLook } from '../users/wardrobe';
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
import { UsersService } from '../users/users.service';
import { CoupleStatus } from './couple.schema';
import { COUPLES_REPOSITORY, CouplesRepository, StoredCouple } from './couples.repository';

const PAIRING_CODE_TTL_MS = 15 * 60 * 1000;
/** A code has only a million values. Without a limit a stranger could try them all in time. */
const PAIRING_ATTEMPTS = 10;

export interface PublicCouple {
  id: string;
  status: CoupleStatus;
  memberCount: number;
  connectedAt?: string;
  partner?: CouplePartnerSummary;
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

function pairingSecret(): string {
  return (
    process.env.PAIRING_CODE_SECRET ??
    process.env.AUTH_JWT_SECRET ??
    'twohearts-development-only-pairing-secret'
  );
}

function hashPairingCode(pairingCode: string): string {
  return createHmac('sha256', pairingSecret()).update(pairingCode).digest('hex');
}

function createPairingCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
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
    const pairingCode = createPairingCode();
    const expiresAt = new Date(Date.now() + PAIRING_CODE_TTL_MS);
    const couple = active
      ? await this.repository.rotatePairingCode(
          active.id,
          hashPairingCode(pairingCode),
          expiresAt,
          new Date(),
        )
      : await this.repository.createPending({
          ownerUserId: user.id,
          pairingCodeHash: hashPairingCode(pairingCode),
          pairingCodeExpiresAt: expiresAt,
        });
    if (!couple) throw new ConflictException('Pairing code could not be created');
    if (user.coupleId !== couple.id)
      await this.usersService.updateById(user.id, { coupleId: couple.id });
    return {
      pairingCode,
      expiresAt: couple.pairingCodeExpiresAt.toISOString(),
      status: couple.status,
    };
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

    const connected = await this.repository.consumePairingCode(codeHash, joiner.id, new Date());
    if (!connected) {
      throw new ConflictException('This pairing code was already used or is no longer available');
    }
    if (joinerCouple && joinerCouple.id !== connected.id) {
      const latestJoinerCouple = await this.repository.findById(joinerCouple.id);
      if (latestJoinerCouple?.status === 'pending') {
        await this.repository.markUnpaired(joinerCouple.id, new Date());
      }
    }
    await this.usersService.updateById(owner.id, { coupleId: connected.id });
    await this.usersService.updateById(joiner.id, { coupleId: connected.id });
    return this.toPublicCouple(connected, joiner.id);
  }

  async getMyCouple(currentUser: AuthenticatedRequestUser): Promise<PublicCouple | null> {
    const couple = await this.repository.findActiveByUserId(currentUser.id);
    return couple ? this.toPublicCouple(couple, currentUser.id) : null;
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
    return {
      id: couple.id,
      status: couple.status,
      memberCount: couple.userIds.length,
      ...(couple.connectedAt ? { connectedAt: couple.connectedAt.toISOString() } : {}),
      ...(partner ? { partner } : {}),
    };
  }
}
