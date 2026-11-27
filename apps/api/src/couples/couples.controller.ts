import { Body, Controller, Delete, Get, Post, UseGuards } from '@nestjs/common';

import { JwtAccessGuard } from '../auth/auth.guard';
import { AuthenticatedRequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { ConnectPartnerDto } from './couples.dto';
import { CouplesService } from './couples.service';

@Controller('couples')
@UseGuards(JwtAccessGuard)
export class CouplesController {
  constructor(private readonly couplesService: CouplesService) {}

  @Post('pairing-code')
  async createPairingCode(@CurrentUser() currentUser: AuthenticatedRequestUser) {
    return { success: true, data: await this.couplesService.generatePairingCode(currentUser) };
  }

  @Post('connect')
  async connect(
    @CurrentUser() currentUser: AuthenticatedRequestUser,
    @Body() input: ConnectPartnerDto,
  ) {
    return {
      success: true,
      data: { couple: await this.couplesService.connect(currentUser, input.pairingCode) },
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
}
