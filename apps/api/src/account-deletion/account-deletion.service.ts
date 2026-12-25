import { Inject, Injectable } from '@nestjs/common';

import type { AuthenticatedRequestUser } from '../auth/auth.types';
import { UsersService } from '../users/users.service';
import {
  ACCOUNT_DELETION_REPOSITORY,
  type AccountDeletionRepository,
} from './account-deletion.repository';
import type { AccountDeletionRequest, DeletionStatus } from './account-deletion.schema';

/** The privacy policy and the app say the same. */
export const DEACTIVATE_WITHIN_HOURS = 24;
export const DELETE_WITHIN_DAYS = 7;
const HOUR_MS = 60 * 60 * 1000;

export type PublicDeletionRequest = {
  status: DeletionStatus;
  requestedAt: string;
  deactivateBy: string;
  deleteBy: string;
};

@Injectable()
export class AccountDeletionService {
  constructor(
    private readonly users: UsersService,
    @Inject(ACCOUNT_DELETION_REPOSITORY) private readonly requests: AccountDeletionRepository,
  ) {}

  async mine(user: AuthenticatedRequestUser): Promise<PublicDeletionRequest | null> {
    const found = await this.requests.find(user.id);
    return found ? toPublic(found) : null;
  }

  async ask(user: AuthenticatedRequestUser, reason?: string): Promise<PublicDeletionRequest> {
    const { email } = await this.users.findById(user.id);
    const now = Date.now();
    const words = reason?.trim();
    return toPublic(
      await this.requests.addOnce({
        userId: user.id,
        email,
        ...(words ? { reason: words } : {}),
        status: 'requested',
        requestedAt: new Date(now),
        deactivateBy: new Date(now + DEACTIVATE_WITHIN_HOURS * HOUR_MS),
        deleteBy: new Date(now + DELETE_WITHIN_DAYS * 24 * HOUR_MS),
      }),
    );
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
