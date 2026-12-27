import { Injectable, Logger } from '@nestjs/common';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createTransport, type Transporter } from 'nodemailer';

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

export function resetLetter(url: string): { subject: string; text: string } {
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

/**
 * MAIL_SMTP_URL with MAIL_FROM sends real letters. MAIL_SINK_DIR writes them into a folder instead,
 * for trying it out on one's own computer; a production server never does that.
 */
@Injectable()
export class MailRecoveryNotifier implements RecoveryNotifier {
  private readonly logger = new Logger('RecoveryMail');
  private readonly base = (
    process.env.PASSWORD_RESET_BASE_URL ||
    process.env.INVITE_BASE_URL ||
    ''
  ).trim();
  private readonly from = process.env.MAIL_FROM?.trim() ?? '';
  private readonly smtpUrl = process.env.MAIL_SMTP_URL?.trim() ?? '';
  private readonly sink =
    process.env.NODE_ENV === 'production' ? '' : (process.env.MAIL_SINK_DIR?.trim() ?? '');
  private transport?: Transporter;

  get ready(): boolean {
    return Boolean(this.base && (this.sink || (this.smtpUrl && this.from)));
  }

  async deliver(email: string, token: string): Promise<void> {
    if (!this.ready) return;
    const letter = resetLetter(resetUrl(this.base, token));
    if (this.sink) {
      await mkdir(this.sink, { recursive: true, mode: 0o700 });
      await writeFile(
        join(this.sink, `${Date.now()}-${randomUUID()}.json`),
        JSON.stringify({ to: email, ...letter }, null, 2),
        { mode: 0o600 },
      );
      return;
    }
    this.transport ??= createTransport(this.smtpUrl);
    try {
      await this.transport.sendMail({ from: this.from, to: email, ...letter });
    } catch (error) {
      // Neither the address nor the link: only that it went wrong, and how the mail server calls it.
      const code = (error as { code?: unknown }).code;
      this.logger.error(
        JSON.stringify({
          event: 'recovery.mail_failed',
          code: typeof code === 'string' ? code : 'UNKNOWN',
        }),
      );
      throw new Error('Recovery mail failed');
    }
  }
}
