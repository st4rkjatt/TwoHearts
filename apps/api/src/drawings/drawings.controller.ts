import { Body, Controller, Delete, Get, Param, Post, Query, UseGuards } from '@nestjs/common';

import { AuthenticatedRequestUser } from '../auth/auth.types';
import { JwtAccessGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { MessagesGateway } from '../messages/messages.gateway';
import { NotificationsService } from '../notifications/notifications.service';
import {
  CreateDrawingDto,
  ListDrawingsDto,
  MarkDrawingDeliveredDto,
  MarkDrawingDismissedDto,
  MarkDrawingOpenedDto,
} from './drawing.dto';
import { DrawingsService } from './drawings.service';

@Controller('drawings')
@UseGuards(JwtAccessGuard)
export class DrawingsController {
  constructor(
    private readonly drawings: DrawingsService,
    private readonly gateway: MessagesGateway,
    private readonly notifications: NotificationsService,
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
