import { Controller, Get, Header } from '@nestjs/common';

import { deleteAccountPage, privacyPage } from './legal-pages';

/** Open to everyone: the Play Store links here. */
@Controller()
export class LegalController {
  @Get('privacy')
  @Header('Content-Type', 'text/html; charset=utf-8')
  privacy(): string {
    return privacyPage();
  }

  @Get('delete-account')
  @Header('Content-Type', 'text/html; charset=utf-8')
  deleteAccount(): string {
    return deleteAccountPage();
  }
}
