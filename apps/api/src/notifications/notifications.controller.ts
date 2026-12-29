import {
  Body,
  Controller,
  Delete,
  forwardRef,
  Get,
  Inject,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';

import { JwtAccessGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthenticatedRequestUser } from '../auth/auth.types';
import { CouplesService } from '../couples/couples.service';
import {
  ChatGroupDto,
  ListNotificationsDto,
  OverlayHugDto,
  RegisterNotificationDeviceDto,
  RemoveChatGroupDto,
  RemoveNotificationDeviceDto,
} from './notifications.dto';
import { NotificationsService } from './notifications.service';

@Controller('notifications')
export class NotificationsController {
  constructor(
    private readonly notifications: NotificationsService,
    @Optional()
    @Inject(forwardRef(() => CouplesService))
    private readonly couplesService?: CouplesService,
  ) {}

  @Get()
  @UseGuards(JwtAccessGuard)
  async list(@CurrentUser() user: AuthenticatedRequestUser, @Query() query: ListNotificationsDto) {
    return {
      success: true,
      data: await (query.grouped
        ? this.notifications.listGroupedInbox(user.id, query.limit, query.filter, query.before)
        : this.notifications.listInbox(user.id, query.limit, query.filter, query.before)),
    };
  }

  @Get('unread-count')
  @UseGuards(JwtAccessGuard)
  async unreadCount(@CurrentUser() user: AuthenticatedRequestUser) {
    return {
      success: true,
      data: { unreadCount: await this.notifications.unreadCount(user.id) },
    };
  }

  @Get('warnings')
  @UseGuards(JwtAccessGuard)
  async warnings(@CurrentUser() user: AuthenticatedRequestUser) {
    return { success: true, data: { warnings: await this.notifications.unreadWarnings(user.id) } };
  }

  @Patch(':id/read')
  @UseGuards(JwtAccessGuard)
  async markRead(@CurrentUser() user: AuthenticatedRequestUser, @Param('id') id: string) {
    return {
      success: true,
      data: await this.notifications.markNotificationRead(user.id, id),
    };
  }

  @Post('read-all')
  @UseGuards(JwtAccessGuard)
  async markAllRead(@CurrentUser() user: AuthenticatedRequestUser) {
    return {
      success: true,
      data: await this.notifications.markAllNotificationsRead(user.id),
    };
  }

  @Delete('read')
  @UseGuards(JwtAccessGuard)
  async clearRead(@CurrentUser() user: AuthenticatedRequestUser) {
    return {
      success: true,
      data: await this.notifications.clearReadNotifications(user.id),
    };
  }

  @Post('chat/read')
  @UseGuards(JwtAccessGuard)
  async readChatGroup(@CurrentUser() user: AuthenticatedRequestUser, @Body() input: ChatGroupDto) {
    return {
      success: true,
      data: await this.notifications.markChatGroupRead(user.id, input.coupleId, input.upTo),
    };
  }

  @Delete('chat')
  @UseGuards(JwtAccessGuard)
  async removeChatGroup(
    @CurrentUser() user: AuthenticatedRequestUser,
    @Query() input: RemoveChatGroupDto,
  ) {
    return {
      success: true,
      data: await this.notifications.deleteChatGroup(
        user.id,
        input.coupleId,
        input.upTo,
        input.state === 'read',
      ),
    };
  }

  @Post('devices')
  @UseGuards(JwtAccessGuard)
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
  @UseGuards(JwtAccessGuard)
  async removeDevice(
    @CurrentUser() user: AuthenticatedRequestUser,
    @Body() input: RemoveNotificationDeviceDto,
  ) {
    await this.notifications.revokeDeviceInstallation(input.installationId, input.token, user.id);
    return { success: true, data: { removed: true } };
  }

  // After 'read', 'chat' and 'devices', which it would otherwise take for an id.
  @Delete(':id')
  @UseGuards(JwtAccessGuard)
  async removeOne(@CurrentUser() user: AuthenticatedRequestUser, @Param('id') id: string) {
    return {
      success: true,
      data: await this.notifications.deleteNotification(user.id, id),
    };
  }

  @Post('devices/overlay-hug')
  async sendOverlayHug(@Body() input: OverlayHugDto) {
    const userId = await this.notifications.verifyOverlayActionDevice(
      input.installationId,
      input.overlayActionSecret,
    );
    if (!userId || !this.couplesService) {
      throw new UnauthorizedException('Overlay action credentials are invalid');
    }
    const interaction = await this.couplesService.sendInteraction(
      { id: userId, email: '' },
      'hug',
      'Sent a hug from the lock screen',
    );
    return { success: true, data: { interaction } };
  }
}
