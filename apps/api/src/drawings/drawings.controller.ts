import {
  Body,
  Controller,
  Delete,
  Get,
  Optional,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';

import { AuthenticatedRequestUser } from '../auth/auth.types';
import { JwtAccessGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { MessagesGateway } from '../messages/messages.gateway';
import { PairMetrics } from '../metrics/pair-metrics';
import { NotificationsService } from '../notifications/notifications.service';
import { drawingReactionTag, drawTag } from '../notifications/push-alerts';
import {
  CreateDrawingDto,
  ListDrawingsDto,
  MarkDrawingDeliveredDto,
  MarkDrawingDismissedDto,
  MarkDrawingOpenedDto,
  ReactToDrawingDto,
} from './drawing.dto';
import { DrawingsService } from './drawings.service';

const INVITE_AGAIN_MS = 60_000;
const INVITE_LASTS_MS = 10 * 60_000;
const MAX_REMEMBERED = 5000;

@Controller('drawings')
@UseGuards(JwtAccessGuard)
export class DrawingsController {
  /** When each person last asked their partner to come and draw. */
  private readonly invited = new Map<string, number>();

  constructor(
    private readonly drawings: DrawingsService,
    private readonly gateway: MessagesGateway,
    private readonly notifications: NotificationsService,
    @Optional() private readonly metrics?: PairMetrics,
  ) {}

  @Get()
  async list(@CurrentUser() user: AuthenticatedRequestUser, @Query() query: ListDrawingsDto) {
    return { success: true, data: { drawings: await this.drawings.list(user, query.limit) } };
  }

  @Get('wallpaper/latest')
  async latestWallpaper(@CurrentUser() user: AuthenticatedRequestUser) {
    return { success: true, data: await this.drawings.latestForWallpaper(user) };
  }

  @Get('analytics')
  async analytics(@CurrentUser() user: AuthenticatedRequestUser) {
    return { success: true, data: { analytics: await this.drawings.getAnalytics(user) } };
  }

  @Post()
  async create(@CurrentUser() user: AuthenticatedRequestUser, @Body() input: CreateDrawingDto) {
    const result = await this.drawings.create(user, input);
    if (!result.duplicate) {
      this.gateway.broadcastDrawing(result.drawing.coupleId, result.drawing);
      this.metrics?.gesture(result.drawing.coupleId, user.id);
      try {
        const created = await this.notifications.notifyDrawingSaved({
          recipientUserId: result.recipientUserId,
          actorUserId: user.id,
          coupleId: result.drawing.coupleId,
          drawingId: result.drawing.id,
          title: result.drawing.title,
        });
        if (created.created) {
          this.gateway.broadcastNotification(result.recipientUserId, {
            notification: created.notification,
            unreadCount: created.unreadCount,
          });
        }
      } catch {
        // In-app notification persistence must not block drawing creation.
      }
      if (!(await this.gateway.isUserDrawing(result.recipientUserId, result.drawing.coupleId))) {
        try {
          await this.notifications.sendDrawing(result.recipientUserId, result.drawing);
        } catch {
          // Persisted drawings remain available through the authenticated pending/history API.
        }
      }
    }
    return {
      success: true,
      data: { drawing: result.drawing, duplicate: result.duplicate },
    };
  }

  /** "Come and draw": on their screen at once, or on their phone. Pressed again within a minute, it is one invite. */
  @Post('invite')
  async invite(@CurrentUser() user: AuthenticatedRequestUser) {
    const { coupleId, partnerId } = await this.drawings.partnerFor(user);
    const now = Date.now();
    const last = this.invited.get(user.id) ?? 0;
    if (now - last >= INVITE_AGAIN_MS && !(await this.gateway.isUserDrawing(partnerId, coupleId))) {
      this.invited.delete(user.id);
      this.invited.set(user.id, now);
      for (const oldest of this.invited.keys()) {
        if (this.invited.size <= MAX_REMEMBERED) break;
        this.invited.delete(oldest);
      }
      const expiresAt = new Date(now + INVITE_LASTS_MS);
      this.gateway.tellMember(partnerId, 'drawing:invited', {
        coupleId,
        fromUserId: user.id,
        expiresAt: expiresAt.toISOString(),
      });
      void this.notifications
        .sendAlertPush(partnerId, 'draw-invite', {
          alertId: `draw:${coupleId}:${now}`,
          coupleId,
          route: '/drawing',
          tag: drawTag(coupleId),
          expiresAt,
        })
        .catch(() => undefined);
    }
    return { success: true, data: { invited: true } };
  }

  @Post(':id/delivered')
  async delivered(
    @CurrentUser() user: AuthenticatedRequestUser,
    @Param('id') id: string,
    @Body() input?: MarkDrawingDeliveredDto,
  ) {
    const drawing = await this.drawings.markDelivered(user, id, input);
    return { success: true, data: { drawing } };
  }

  @Post(':id/opened')
  async opened(
    @CurrentUser() user: AuthenticatedRequestUser,
    @Param('id') id: string,
    @Body() input?: MarkDrawingOpenedDto,
  ) {
    const drawing = await this.drawings.markOpened(user, id, input);
    try {
      const unreadCount = await this.notifications.markDrawingNotificationRead(user.id, id);
      this.gateway.broadcastNotificationRead(user.id, { entityId: id, unreadCount });
    } catch {
      // Keep drawing open resilient even if notification badge sync fails.
    }
    return { success: true, data: { drawing } };
  }

  /** One tap back to who drew it. Another emoji takes the place of the first and does not ring again. */
  @Post(':id/reaction')
  async react(
    @CurrentUser() user: AuthenticatedRequestUser,
    @Param('id') id: string,
    @Body() input: ReactToDrawingDto,
  ) {
    const { drawing, changed } = await this.drawings.react(user, id, input.emoji);
    if (changed) {
      const { coupleId, senderUserId } = drawing;
      this.gateway.broadcastDrawingReaction(coupleId, {
        id,
        fromUserId: user.id,
        emoji: input.emoji ?? null,
      });
      if (input.emoji) {
        this.metrics?.gesture(coupleId, user.id);
        try {
          const told = await this.notifications.notifyDrawingReaction({
            recipientUserId: senderUserId,
            actorUserId: user.id,
            coupleId,
            drawingId: id,
            emoji: input.emoji,
            title: drawing.title,
          });
          if (told.created) {
            this.gateway.broadcastNotification(senderUserId, {
              notification: told.notification,
              unreadCount: told.unreadCount,
            });
            void this.notifications
              .sendAlertPush(senderUserId, 'drawing-reaction', {
                alertId: id,
                coupleId,
                route: `/drawing?drawingId=${encodeURIComponent(id)}&source=notification`,
                tag: drawingReactionTag(coupleId),
              })
              .catch(() => undefined);
          }
        } catch {
          // The reaction is kept and shown on the drawing itself.
        }
      }
    }
    return { success: true, data: { drawing } };
  }

  @Post(':id/dismissed')
  async dismissed(
    @CurrentUser() user: AuthenticatedRequestUser,
    @Param('id') id: string,
    @Body() input?: MarkDrawingDismissedDto,
  ) {
    const drawing = await this.drawings.markDismissed(user, id, input);
    return { success: true, data: { drawing } };
  }

  @Delete(':id')
  async remove(@CurrentUser() user: AuthenticatedRequestUser, @Param('id') id: string) {
    const deleted = await this.drawings.remove(user, id);
    this.gateway.broadcastDrawingDeleted(deleted.coupleId, deleted.id);
    try {
      const updates = await this.notifications.deleteDrawingNotifications(deleted.id);
      updates.forEach((item) =>
        this.gateway.broadcastNotificationRead(item.userId, {
          entityId: deleted.id,
          unreadCount: item.unreadCount,
        }),
      );
    } catch {
      // Deletion succeeds even if inbox cleanup fails.
    }
    return { success: true, data: { deleted: true, id: deleted.id } };
  }
}
