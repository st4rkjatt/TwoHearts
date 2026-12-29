import { Injectable, Logger } from '@nestjs/common';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createTransport, type Transporter } from 'nodemailer';

import { CONTACT_EMAIL } from '../legal/contact';

export type Letter = { subject: string; text: string };

/** A mailbox password is only ever sent to the configured GoDaddy service over TLS. */
function smtpSettings() {
  const pass = process.env.MAIL_SMTP_PASSWORD?.replace(/\r?\n$/, '');
  if (pass?.trim()) {
    return {
      host: 'smtpout.secureserver.net',
      port: 465,
      secure: true,
      auth: { user: CONTACT_EMAIL, pass },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
      disableFileAccess: true,
      disableUrlAccess: true,
    };
  }
  return process.env.MAIL_SMTP_URL?.trim() || undefined;
}

@Injectable()
export class Mailer {
  private readonly logger = new Logger('Mail');
  private readonly smtp = smtpSettings();
  private readonly sink =
    process.env.NODE_ENV === 'production' ? '' : (process.env.MAIL_SINK_DIR?.trim() ?? '');
  private transport?: Transporter;

  /** Whether a letter can leave this server at all. */
  get ready(): boolean {
    return Boolean(this.sink || this.smtp);
  }

  async send(to: string, letter: Letter): Promise<void> {
    if (!this.ready) return;
    if (this.sink) {
      await mkdir(this.sink, { recursive: true, mode: 0o700 });
      await writeFile(
        join(this.sink, `${Date.now()}-${randomUUID()}.json`),
        JSON.stringify({ to, ...letter }, null, 2),
        { mode: 0o600 },
      );
      return;
    }
    if (!this.smtp) return;
    try {
      this.transport ??= createTransport(this.smtp);
      await this.transport.sendMail({
        from: { name: 'Feelmii', address: CONTACT_EMAIL },
        to,
        ...letter,
      });
      this.logger.log(JSON.stringify({ event: 'mail.smtp_accepted' }));
    } catch (error) {
      // Neither the address nor the letter: only that it went wrong, and how the mail server calls it.
      const code = (error as { code?: unknown } | null)?.code;
      this.logger.error(
        JSON.stringify({
          event: 'mail.failed',
          code: typeof code === 'string' && /^E[A-Z0-9_]{1,24}$/.test(code) ? code : 'UNKNOWN',
        }),
      );
      throw new Error('Mail failed');
    }
  }
}
