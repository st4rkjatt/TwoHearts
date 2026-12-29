import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';

import type { AuthenticatedRequestUser } from '../auth/auth.types';
import { ACCESS_TOKEN_SECONDS } from '../auth/auth.service';
import { mapPage, type PageQuery } from '../common/paging';
import { MessagesGateway } from '../messages/messages.gateway';
import { UsersService } from '../users/users.service';
import {
  ACCOUNT_DELETION_REPOSITORY,
  type AccountDeletionRepository,
} from './account-deletion.repository';
import {
  type AccountDeletionRequest,
  DELETION_STATUSES,
  type DeletionStatus,
} from './account-deletion.schema';
import { AccountEraser } from './account-eraser';

/** The privacy policy and the app say the same. */
export const DEACTIVATE_WITHIN_HOURS = 24;
export const DELETE_WITHIN_DAYS = 7;
const HOUR_MS = 60 * 60 * 1000;

export const DELETION_VIEWS = ['waiting', ...DELETION_STATUSES] as const;
export type DeletionView = (typeof DELETION_VIEWS)[number];

export type PublicDeletionRequest = {
  status: DeletionStatus;
  requestedAt: string;
  deactivateBy: string;
  deleteBy: string;
};

/** What the owner sees in the admin app. */
export type AdminDeletionRequest = PublicDeletionRequest & {
  userId: string;
  email?: string;
  reason?: string;
  deactivatedAt?: string;
  /** From when on deleting is allowed. */
  canDeleteFrom?: string;
  deletedAt?: string;
};

@Injectable()
export class AccountDeletionService {
  constructor(
    private readonly users: UsersService,
    @Inject(ACCOUNT_DELETION_REPOSITORY) private readonly requests: AccountDeletionRepository,
    private readonly gateway: MessagesGateway,
    private readonly eraser: AccountEraser,
  ) {}

  async mine(user: AuthenticatedRequestUser): Promise<PublicDeletionRequest | null> {
    const found = await this.requests.find(user.id);
    return found ? toPublic(found) : null;
  }

  async ask(user: AuthenticatedRequestUser, reason?: string): Promise<PublicDeletionRequest> {
    const { email } = await this.users.findById(user.id);
    return toPublic(await this.add(user.id, email, reason));
  }

  /** The policy also lets people ask by email; the owner has checked who wrote. */
  async askedByEmail(email: string): Promise<AdminDeletionRequest> {
    const user = await this.users.findByEmail(email);
    if (!user) throw new NotFoundException('No account has this email');
    return toAdmin(await this.add(user.id, user.email));
  }

  async of(userId: string): Promise<AdminDeletionRequest | undefined> {
    const found = await this.requests.find(userId);
    return found ? toAdmin(found) : undefined;
  }

  /** Who waits, the longest first; or what is done, the newest first. */
  async list({ show, ...query }: PageQuery & { show: DeletionView }) {
    const page = await this.requests.search({
      ...query,
      statuses: show === 'waiting' ? ['requested', 'deactivated'] : [show],
      newestFirst: show === 'deleted',
    });
    return mapPage(page, (requests) => requests.map(toAdmin));
  }

  async waiting() {
    const [asked, off] = await Promise.all([
      this.requests.waiting('requested'),
      this.requests.waiting('deactivated'),
    ]);
    const due = (count: number, next?: Date) => ({
      count,
      ...(next ? { nextDeadline: next.toISOString() } : {}),
    });
    return {
      toSwitchOff: due(asked.count, asked.first?.deactivateBy),
      toDelete: due(off.count, off.first?.deleteBy),
    };
  }

  /** Signed out everywhere and unable to come back. Nothing is erased yet. */
  async switchOff(userId: string): Promise<AdminDeletionRequest> {
    const request = await this.known(userId);
    if (request.status !== 'requested') return toAdmin(request);
    const now = new Date();
    await this.users.updateById(userId, {
      switchedOffAt: now,
      refreshTokenHash: undefined,
      refreshTokenExpiresAt: undefined,
      passwordResetTokenHash: undefined,
      passwordResetExpiresAt: undefined,
    });
    await this.eraser.forgetPhones(userId);
    this.gateway.disconnectUser(userId);
    await this.requests.markDeactivated(userId, now);
    return toAdmin(await this.known(userId));
  }

  /** For good. Can be called again when it failed half way. */
  async erase(userId: string): Promise<AdminDeletionRequest> {
    const request = await this.known(userId);
    if (request.status === 'deleted') return toAdmin(request);
    if (request.status !== 'deactivated' || !request.deactivatedAt) {
      throw new ConflictException('Switch the account off first');
    }
    // A phone may still hold a pass from before; with it, it could write again after the erasing.
    if (Date.now() < +canDeleteFrom(request.deactivatedAt)) {
      throw new ConflictException('Wait 15 minutes after switching the account off');
    }
    this.gateway.disconnectUser(userId);
    await this.eraser.erase(userId);
    await this.requests.markDeleted(userId, new Date());
    return toAdmin(await this.known(userId));
  }

  private async known(userId: string): Promise<AccountDeletionRequest> {
    const request = await this.requests.find(userId);
    if (!request) throw new NotFoundException('This person did not ask to be deleted');
    return request;
  }

  private add(userId: string, email: string, reason?: string): Promise<AccountDeletionRequest> {
    const now = Date.now();
    const words = reason?.trim();
    return this.requests.addOnce({
      userId,
      email,
      ...(words ? { reason: words } : {}),
      status: 'requested',
      requestedAt: new Date(now),
      deactivateBy: new Date(now + DEACTIVATE_WITHIN_HOURS * HOUR_MS),
      deleteBy: new Date(now + DELETE_WITHIN_DAYS * 24 * HOUR_MS),
    });
  }
}

function toPublic(request: AccountDeletionRequest): PublicDeletionRequest {
  return {
    status: request.status,
    requestedAt: request.requestedAt.toISOString(),
    deactivateBy: request.deactivateBy.toISOString(),
    deleteBy: request.deleteBy.toISOString(),
  };
}

const canDeleteFrom = (deactivatedAt: Date) =>
  new Date(deactivatedAt.getTime() + ACCESS_TOKEN_SECONDS * 1000);

function toAdmin(request: AccountDeletionRequest): AdminDeletionRequest {
  const { userId, email, reason, deactivatedAt, deletedAt } = request;
  return {
    ...toPublic(request),
    userId,
    ...(email ? { email } : {}),
    ...(reason ? { reason } : {}),
    ...(deactivatedAt
      ? {
          deactivatedAt: deactivatedAt.toISOString(),
          canDeleteFrom: canDeleteFrom(deactivatedAt).toISOString(),
        }
      : {}),
    ...(deletedAt ? { deletedAt: deletedAt.toISOString() } : {}),
  };
}
