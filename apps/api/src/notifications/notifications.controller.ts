import { Body, Controller, Delete, Post, UseGuards } from '@nestjs/common';

import { JwtAccessGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { AuthenticatedRequestUser } from '../auth/auth.types';
import { RegisterNotificationDeviceDto, RemoveNotificationDeviceDto } from './notifications.dto';
import { NotificationsService } from './notifications.service';

@Controller('notifications')
@UseGuards(JwtAccessGuard)
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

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
