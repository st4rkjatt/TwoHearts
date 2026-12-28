import { Injectable } from '@nestjs/common';

import { type Letter, Mailer } from '../common/mailer';

export interface RecoveryNotifier {
  /** Whether a letter can leave this server at all. The same for every address. */
  readonly ready: boolean;
  deliver(email: string, token: string): Promise<void>;
}
export const RECOVERY_NOTIFIER = Symbol('RECOVERY_NOTIFIER');

export const RESET_MINUTES = 30;

/** The page that takes the new password. The secret stands behind the #, so no server log sees it. */
export function resetUrl(base: string, token: string): string {
  return `${base.replace(/\/+$/, '')}/reset-password#t=${encodeURIComponent(token)}`;
}

export function resetLetter(url: string): Letter {
  return {
    subject: 'Set a new Feelmii password',
    text: [
      'Someone asked for a new password for your Feelmii account.',
      '',
      `Open this link to choose one. It works once, for ${RESET_MINUTES} minutes:`,
      url,
      '',
      'Was it not you? Then do nothing. Your password stays as it is.',
      '',
      'Good to know: a new password brings back your account, but not old locked messages on a new phone. Their key was only ever on your old phone.',
    ].join('\n'),
  };
}

@Injectable()
export class MailRecoveryNotifier implements RecoveryNotifier {
  private readonly base = (
    process.env.PASSWORD_RESET_BASE_URL ||
    process.env.INVITE_BASE_URL ||
    ''
  ).trim();

  constructor(private readonly mailer: Mailer) {}

  get ready(): boolean {
    return Boolean(this.base && this.mailer.ready);
  }

  async deliver(email: string, token: string): Promise<void> {
    if (this.ready) await this.mailer.send(email, resetLetter(resetUrl(this.base, token)));
  }
}
