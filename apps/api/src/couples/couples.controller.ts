import {
  Body,
  Controller,
  Delete,
  forwardRef,
  Get,
  Inject,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';

import { JwtAccessGuard } from '../auth/auth.guard';
import { AuthenticatedRequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { MessagesGateway } from '../messages/messages.gateway';
import { NotificationsService } from '../notifications/notifications.service';
import {
  ConnectPartnerDto,
  InviteDecisionDto,
  InviteLookupDto,
  SendInteractionDto,
} from './couples.dto';
import { CouplesService } from './couples.service';

function readClientIp(request: Request): string | undefined {
  const ip = request.ip ?? request.socket?.remoteAddress;
  return typeof ip === 'string' && ip.trim().length > 0 ? ip.trim() : undefined;
}

@Controller('couples')
@UseGuards(JwtAccessGuard)
export class CouplesController {
  constructor(
    private readonly couplesService: CouplesService,
    @Inject(forwardRef(() => NotificationsService))
    private readonly notifications: NotificationsService,
    @Inject(forwardRef(() => MessagesGateway))
    private readonly gateway: MessagesGateway,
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
        const created = await this.notifications.notifyPartnerConnected({
          recipientUserId: couple.partner.id,
          actorUserId: currentUser.id,
          coupleId: couple.id,
        });
        if (created.created) {
          this.gateway.broadcastNotification(couple.partner.id, {
            notification: created.notification,
            unreadCount: created.unreadCount,
          });
          void this.notifications
            .alertConnected(couple.partner.id, couple.id)
            .catch(() => undefined);
        }
      } catch {
        // Pairing remains successful even if inbox notification creation fails.
      }
    }
    return {
      success: true,
      data: { couple },
    };
  }

  @Post('invites')
  async createInvite(@CurrentUser() currentUser: AuthenticatedRequestUser) {
    return { success: true, data: await this.couplesService.createInvite(currentUser) };
  }

  @Get('invites/state')
  async getInviteState(@CurrentUser() currentUser: AuthenticatedRequestUser) {
    return { success: true, data: await this.couplesService.getInviteState(currentUser) };
  }

  @Delete('invites')
  async cancelInvite(@CurrentUser() currentUser: AuthenticatedRequestUser) {
    return { success: true, data: await this.couplesService.cancelInvite(currentUser) };
  }

  @Post('invites/preview')
  async previewInvite(
    @CurrentUser() currentUser: AuthenticatedRequestUser,
    @Body() input: InviteLookupDto,
    @Req() request: Request,
  ) {
    return {
      success: true,
      data: await this.couplesService.previewInvite(currentUser, input, readClientIp(request)),
    };
  }

  @Post('invites/request')
  async requestInvite(
    @CurrentUser() currentUser: AuthenticatedRequestUser,
    @Body() input: InviteLookupDto,
    @Req() request: Request,
  ) {
    return {
      success: true,
      data: await this.couplesService.requestInvite(currentUser, input, readClientIp(request)),
    };
  }

  @Post('invites/approve')
  async approveInvite(
    @CurrentUser() currentUser: AuthenticatedRequestUser,
    @Body() input: InviteDecisionDto,
  ) {
    return {
      success: true,
      data: {
        couple: await this.couplesService.approveInvite(currentUser, input.requesterUserId),
      },
    };
  }

  @Post('invites/decline')
  async declineInvite(
    @CurrentUser() currentUser: AuthenticatedRequestUser,
    @Body() input: InviteDecisionDto,
  ) {
    return {
      success: true,
      data: await this.couplesService.declineInvite(
        currentUser,
        input.requesterUserId,
        input.burnInvite ?? true,
      ),
    };
  }

  @Post('invites/withdraw')
  async withdrawInviteRequest(@CurrentUser() currentUser: AuthenticatedRequestUser) {
    return { success: true, data: await this.couplesService.withdrawInviteRequest(currentUser) };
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
