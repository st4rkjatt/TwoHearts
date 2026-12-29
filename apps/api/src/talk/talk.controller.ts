import { Controller, Get, Header, HttpCode, Post, UseGuards } from '@nestjs/common';

import { JwtAccessGuard } from '../auth/auth.guard';
import { AuthenticatedRequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { TalkGateway } from './talk.gateway';
import { TalkService } from './talk.service';

@Controller('talk')
@UseGuards(JwtAccessGuard)
export class TalkController {
  constructor(
    private readonly talk: TalkService,
    private readonly gateway: TalkGateway,
  ) {}

  // A cached answer would carry an old clock and an old state.
  @Get('session')
  @Header('Cache-Control', 'no-store')
  async getSession(@CurrentUser() user: AuthenticatedRequestUser) {
    return { success: true, data: { session: await this.talk.getSession(user) } };
  }

  /** Calls the partner to Talk. Whether they were there already, or called just now, is no error. */
  @Post('call')
  @HttpCode(200)
  async call(@CurrentUser() user: AuthenticatedRequestUser) {
    const called = await this.talk.callPartner(user.id);
    if (called) this.gateway.tellCalled(called);
    return { success: true, data: { called: true } };
  }
}
