import { Injectable } from '@nestjs/common';

import { MessagesGateway } from '../messages/messages.gateway';
import type { TeamKind } from '../notifications/app-notification.schema';
import { NotificationsService } from '../notifications/notifications.service';

export type TeamLetter = { kind: TeamKind; id: string; title: string; body: string };

/** The one way from the team to somebody's phone: their inbox, the open app and a push. */
@Injectable()
export class TeamLetters {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly gateway: MessagesGateway,
  ) {}

  /** False when they had this very letter before; then nothing rings a second time. */
  async send(userId: string, letter: TeamLetter): Promise<boolean> {
    const arrived = await this.notifications.fromTeam(userId, letter);
    if (!arrived) return false;
    this.gateway.broadcastNotification(userId, arrived);
    // It is in their inbox already, so a push that fails takes nothing away.
    await this.notifications.ringFromTeam(userId, letter.kind, letter.id).catch(() => false);
    return true;
  }

  async takeBack({ kind, id }: Pick<TeamLetter, 'kind' | 'id'>): Promise<void> {
    await this.notifications.takeBackFromTeam(kind, id);
  }

  /** Ids of the warnings that somebody has not read yet. */
  async unreadWarnings(userId: string): Promise<Set<string>> {
    const warnings = await this.notifications.unreadWarnings(userId);
    return new Set(warnings.flatMap(({ entityId }) => entityId ?? []));
  }
}
