import { Controller, Get, Header } from '@nestjs/common';

import { deleteAccountPage, joinPage, privacyPage } from './legal-pages';

/** Open to everyone: the Play Store and invite links lead here. */
@Controller()
export class LegalController {
  @Get('privacy')
  @Header('Content-Type', 'text/html; charset=utf-8')
  privacy(): string {
    return privacyPage();
  }

  @Get('join')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Referrer-Policy', 'no-referrer')
  join(): string {
    return joinPage();
  }

  @Get('delete-account')
  @Header('Content-Type', 'text/html; charset=utf-8')
  deleteAccount(): string {
    return deleteAccountPage();
  }
}
