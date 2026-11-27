import { Body, Controller, Delete, forwardRef, Get, Inject, Post, UseGuards } from '@nestjs/common';

import { JwtAccessGuard } from '../auth/auth.guard';
import { AuthenticatedRequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { NotificationsService } from '../notifications/notifications.service';
import { ConnectPartnerDto, SendInteractionDto } from './couples.dto';
import { CouplesService } from './couples.service';

@Controller('couples')
@UseGuards(JwtAccessGuard)
export class CouplesController {
  constructor(
    private readonly couplesService: CouplesService,
    @Inject(forwardRef(() => NotificationsService))
    private readonly notifications: NotificationsService,
  ) {}

  @Post('pairing-code')
  async createPairingCode(@CurrentUser() currentUser: AuthenticatedRequestUser) {
    return { success: true, data: await this.couplesService.generatePairingCode(currentUser) };
  }

  @Post('connect')
  async connect(
    @CurrentUser() currentUser: AuthenticatedRequestUser,
    @Body() input: ConnectPartnerDto,
  ) {
    const couple = await this.couplesService.connect(currentUser, input.pairingCode);
    if (couple.partner?.id) {
      try {
        await this.notifications.notifyPartnerConnected({
          recipientUserId: couple.partner.id,
          actorUserId: currentUser.id,
          coupleId: couple.id,
        });
      } catch {
        // Pairing remains successful even if inbox notification creation fails.
      }
    }
    return {
      success: true,
      data: { couple },
    };
  }

  @Get('me')
  async getMe(@CurrentUser() currentUser: AuthenticatedRequestUser) {
    return { success: true, data: { couple: await this.couplesService.getMyCouple(currentUser) } };
  }

  @Delete('me')
  async unpair(@CurrentUser() currentUser: AuthenticatedRequestUser) {
    return { success: true, data: await this.couplesService.unpair(currentUser) };
  }

  @Post('me/interactions')
  async sendInteraction(
    @CurrentUser() currentUser: AuthenticatedRequestUser,
    @Body() input: SendInteractionDto,
  ) {
    const interaction = await this.couplesService.sendInteraction(
      currentUser,
      input.kind,
      input.message,
    );
    return { success: true, data: { interaction } };
  }
}
