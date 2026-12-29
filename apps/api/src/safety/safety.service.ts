import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';

import { AuthRateLimiter } from '../auth/auth-rate-limiter';
import { AuthenticatedRequestUser } from '../auth/auth.types';
import { mapPage, type PageQuery } from '../common/paging';
import { CouplesService } from '../couples/couples.service';
import { MESSAGES_REPOSITORY, MessagesRepository } from '../messages/messages.repository';
import { UsersService } from '../users/users.service';
import { BLOCKS_REPOSITORY, BlocksRepository } from './blocks.repository';
import {
  ReportCategory,
  ReportedMessage,
  REPORTS_REPOSITORY,
  ReportsRepository,
  ReportStatus,
  StoredReport,
} from './reports.repository';

const REPORTS_PER_DAY = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class SafetyService {
  constructor(
    @Inject(BLOCKS_REPOSITORY) private readonly blocks: BlocksRepository,
    @Inject(REPORTS_REPOSITORY) private readonly reports: ReportsRepository,
    @Inject(MESSAGES_REPOSITORY) private readonly messages: MessagesRepository,
    private readonly couples: CouplesService,
    private readonly users: UsersService,
    private readonly limiter: AuthRateLimiter,
  ) {}

  /** The same answer for a stranger and for nobody, so that ids cannot be tried out. */
  private async assertMet(userId: string, otherId: string) {
    const meeting = userId === otherId ? undefined : await this.couples.haveMet(userId, otherId);
    if (!meeting) throw new ForbiddenException('This person is not available');
    return meeting;
  }

  /** Ends everything between the two at once. The other one is not told why. */
  async block(user: AuthenticatedRequestUser, otherId: string) {
    await this.assertMet(user.id, otherId);
    // First of all: from here on nothing new can begin, whatever the steps below run into.
    await this.blocks.add(user.id, otherId, new Date());
    const couple = await this.couples.getMyCouple(user);
    const wasConnected = couple?.status === 'connected' && couple.partner?.id === otherId;
    if (wasConnected) await this.couples.unpair(user);
    await this.couples.endInvitesBetween(user.id, otherId);
    return { blocked: true, disconnected: wasConnected };
  }

  async unblock(user: AuthenticatedRequestUser, otherId: string) {
    await this.blocks.remove(user.id, otherId);
    return { blocked: false };
  }

  async blocked(user: AuthenticatedRequestUser) {
    const list = await this.blocks.listBy(user.id);
    const people = await Promise.all(
      list.map(async ({ blockedUserId, blockedAt }) => ({
        userId: blockedUserId,
        // Their account may be gone; the block may still be taken away.
        displayName: await this.users
          .findById(blockedUserId)
          .then(({ displayName }) => displayName)
          .catch(() => 'Deleted account'),
        blockedAt: blockedAt.toISOString(),
      })),
    );
    return { people };
  }

  async report(
    user: AuthenticatedRequestUser,
    input: {
      userId: string;
      clientReportId: string;
      category: ReportCategory;
      details?: string;
      messages?: Array<{ id: string; text: string }>;
    },
  ) {
    const { coupleId } = await this.assertMet(user.id, input.userId);
    this.limiter.check(`report:${user.id}`, REPORTS_PER_DAY, DAY_MS);
    const { report } = await this.reports.create({
      reporterUserId: user.id,
      reportedUserId: input.userId,
      ...(coupleId ? { coupleId } : {}),
      clientReportId: input.clientReportId,
      category: input.category,
      ...(input.details ? { details: input.details } : {}),
      messages: coupleId ? await this.chosen(coupleId, input.messages ?? []) : [],
      createdAt: new Date(),
    });
    return { reportId: report.id, status: 'received' as const };
  }

  private async chosen(
    coupleId: string,
    picked: Array<{ id: string; text: string }>,
  ): Promise<ReportedMessage[]> {
    const found = await Promise.all(
      picked.map(async ({ id, text }) => {
        const message = await this.messages.findById(id);
        if (!message || message.coupleId !== coupleId || message.deletedAt) return [];
        const confirmed = !message.sealed;
        return [
          {
            messageId: message.id,
            senderUserId: message.senderUserId,
            sentAt: message.createdAt,
            text: confirmed ? message.content : text,
            confirmed,
          },
        ];
      }),
    );
    return found.flat();
  }

  /** The text is a part of the name or email of either of the two. */
  async reviewQueue({
    text,
    ...query
  }: PageQuery & { status: ReportStatus; category?: ReportCategory }) {
    const userIds = text ? await this.users.idsMatching(text) : undefined;
    const page = await this.reports.search({ ...query, ...(userIds ? { userIds } : {}) });
    return mapPage(page, (reports) => this.withNames(reports));
  }

  async reviewStep(id: string, status: ReportStatus, note?: string, by?: string) {
    const report = await this.reports.addStep(id, {
      at: new Date(),
      status,
      ...(note ? { note } : {}),
      ...(by ? { by } : {}),
    });
    if (!report) throw new NotFoundException('Report not found');
    return this.shown(report);
  }

  async reviewOne(id: string) {
    const report = await this.reports.findById(id);
    if (!report) throw new NotFoundException('Report not found');
    return this.shown(report);
  }

  private async shown(report: StoredReport) {
    const [[named], reportsAboutThem] = await Promise.all([
      this.withNames([report]),
      this.countAbout(report.reportedUserId),
    ]);
    return { ...named!, reportsAboutThem };
  }

  private async withNames<T extends { reporterUserId: string; reportedUserId: string }>(
    reports: T[],
  ) {
    const names = await this.users.namesOf(
      reports.flatMap(({ reporterUserId, reportedUserId }) => [reporterUserId, reportedUserId]),
    );
    const name = (id: string) => names.get(id) ?? 'Deleted account';
    return reports.map((report) => ({
      ...report,
      reporterName: name(report.reporterUserId),
      reportedName: name(report.reportedUserId),
    }));
  }

  countAbout(reportedUserId: string): Promise<number> {
    return this.reports.count({ reportedUserId });
  }

  async waiting() {
    const [open, reviewing, urgent] = await Promise.all([
      this.reports.count({ status: 'open' }),
      this.reports.count({ status: 'reviewing' }),
      this.reports.count({ status: 'open', urgent: true }),
    ]);
    return { open, reviewing, urgent };
  }
}
