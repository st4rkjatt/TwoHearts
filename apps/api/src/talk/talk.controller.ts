import { Controller, Get, Header, UseGuards } from '@nestjs/common';

import { JwtAccessGuard } from '../auth/auth.guard';
import { AuthenticatedRequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { TalkService } from './talk.service';

@Controller('talk')
@UseGuards(JwtAccessGuard)
export class TalkController {
  constructor(private readonly talk: TalkService) {}

  // A cached answer would carry an old clock and an old state.
  @Get('session')
  @Header('Cache-Control', 'no-store')
  async getSession(@CurrentUser() user: AuthenticatedRequestUser) {
    return { success: true, data: { session: await this.talk.getSession(user) } };
  }
}
