import { Controller, Get, Header } from '@nestjs/common';

import {
  deleteAccountPage,
  joinPage,
  privacyPage,
  resetPasswordPage,
  termsPage,
} from './legal-pages';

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

  @Get('terms')
  @Header('Content-Type', 'text/html; charset=utf-8')
  terms(): string {
    return termsPage();
  }

  @Get('reset-password')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('Cache-Control', 'no-store')
  @Header('X-Frame-Options', 'DENY')
  resetPassword(): string {
    return resetPasswordPage();
  }

  @Get('delete-account')
  @Header('Content-Type', 'text/html; charset=utf-8')
  deleteAccount(): string {
    return deleteAccountPage();
  }
}
