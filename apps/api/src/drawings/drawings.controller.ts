import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';

import { AuthenticatedRequestUser } from '../auth/auth.types';
import { JwtAccessGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { MessagesGateway } from '../messages/messages.gateway';
import { NotificationsService } from '../notifications/notifications.service';
import { CreateDrawingDto, ListDrawingsDto } from './drawing.dto';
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

  @Post()
  async create(@CurrentUser() user: AuthenticatedRequestUser, @Body() input: CreateDrawingDto) {
    const result = await this.drawings.create(user, input);
    if (!result.duplicate) {
      this.gateway.broadcastDrawing(result.drawing.coupleId, result.drawing);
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
  async delivered(@CurrentUser() user: AuthenticatedRequestUser, @Param('id') id: string) {
    const drawing = await this.drawings.markDelivered(user, id);
    return { success: true, data: { drawing } };
  }

  @Post(':id/opened')
  async opened(@CurrentUser() user: AuthenticatedRequestUser, @Param('id') id: string) {
    const drawing = await this.drawings.markOpened(user, id);
    return { success: true, data: { drawing } };
  }

  @Post(':id/dismissed')
  async dismissed(@CurrentUser() user: AuthenticatedRequestUser, @Param('id') id: string) {
    const drawing = await this.drawings.markDismissed(user, id);
    return { success: true, data: { drawing } };
  }
}
