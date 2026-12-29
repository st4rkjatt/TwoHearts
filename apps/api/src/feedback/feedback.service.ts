import { Inject, Injectable, NotFoundException } from '@nestjs/common';

import { AuthRateLimiter } from '../auth/auth-rate-limiter';
import { mapPage } from '../common/paging';
import { UsersService } from '../users/users.service';
import {
  FEEDBACK_REPOSITORY,
  type FeedbackRepository,
  type FeedbackSearch,
  type FeedbackStatus,
  type NewFeedback,
  type StoredFeedback,
} from './feedback.repository';

const PER_DAY = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class FeedbackService {
  constructor(
    @Inject(FEEDBACK_REPOSITORY) private readonly repository: FeedbackRepository,
    private readonly users: UsersService,
    private readonly limiter: AuthRateLimiter,
  ) {}

  async add(userId: string, feedback: Omit<NewFeedback, 'userId' | 'createdAt'>): Promise<void> {
    this.limiter.check(`feedback:${userId}`, PER_DAY, DAY_MS);
    await this.repository.addOnce({ ...feedback, userId, createdAt: new Date() });
  }

  /** The text is a part of what was written, or of the name or email of who wrote it. */
  async list({ text, ...query }: Omit<FeedbackSearch, 'userIds'>) {
    const found = text ? { text, userIds: await this.users.idsMatching(text) } : {};
    const page = await this.repository.search({ ...query, ...found });
    return mapPage(page, (rows) => this.withNames(rows));
  }

  async move(id: string, status: FeedbackStatus) {
    const feedback = await this.repository.setStatus(id, status);
    if (!feedback) throw new NotFoundException('This feedback is gone');
    return (await this.withNames([feedback]))[0]!;
  }

  private async withNames(rows: StoredFeedback[]) {
    const names = await this.users.namesOf(rows.map(({ userId }) => userId));
    return rows.map((row) => ({ ...row, userName: names.get(row.userId) ?? 'Deleted account' }));
  }

  unread(): Promise<number> {
    return this.repository.countNew();
  }
}
