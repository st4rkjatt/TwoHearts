import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';

import { JwtAccessGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthenticatedRequestUser } from '../auth/auth.types';
import {
  ListNotificationsDto,
  RegisterNotificationDeviceDto,
  RemoveNotificationDeviceDto,
} from './notifications.dto';
import { NotificationsService } from './notifications.service';

@Controller('notifications')
@UseGuards(JwtAccessGuard)
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  async list(@CurrentUser() user: AuthenticatedRequestUser, @Query() query: ListNotificationsDto) {
    return {
      success: true,
      data: await this.notifications.listInbox(user.id, query.limit, query.filter),
    };
  }

  @Get('unread-count')
  async unreadCount(@CurrentUser() user: AuthenticatedRequestUser) {
    return {
      success: true,
      data: { unreadCount: await this.notifications.unreadCount(user.id) },
    };
  }

  @Patch(':id/read')
  async markRead(@CurrentUser() user: AuthenticatedRequestUser, @Param('id') id: string) {
    return {
      success: true,
      data: await this.notifications.markNotificationRead(user.id, id),
    };
  }

  @Post('read-all')
  async markAllRead(@CurrentUser() user: AuthenticatedRequestUser) {
    return {
      success: true,
      data: await this.notifications.markAllNotificationsRead(user.id),
    };
  }

  @Post('devices')
  async registerDevice(
    @CurrentUser() user: AuthenticatedRequestUser,
    @Body() input: RegisterNotificationDeviceDto,
  ) {
    return {
      success: true,
      data: await this.notifications.registerDevice(user.id, input),
    };
  }

  @Delete('devices')
  async removeDevice(
    @CurrentUser() user: AuthenticatedRequestUser,
    @Body() input: RemoveNotificationDeviceDto,
  ) {
    await this.notifications.revokeDeviceInstallation(input.installationId, input.token);
    return { success: true, data: { removed: true } };
  }
}
