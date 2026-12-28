import { Injectable, Logger } from '@nestjs/common';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createTransport, type Transporter } from 'nodemailer';

import { CONTACT_EMAIL } from '../legal/contact';

export type Letter = { subject: string; text: string };

/**
 * MAIL_SMTP_URL sends real letters, from the company's own address. MAIL_SINK_DIR writes them into a
 * folder instead, for trying it out on one's own computer; a production server never does that.
 */
@Injectable()
export class Mailer {
  private readonly logger = new Logger('Mail');
  private readonly smtpUrl = process.env.MAIL_SMTP_URL?.trim() ?? '';
  private readonly sink =
    process.env.NODE_ENV === 'production' ? '' : (process.env.MAIL_SINK_DIR?.trim() ?? '');
  private transport?: Transporter;

  /** Whether a letter can leave this server at all. */
  get ready(): boolean {
    return Boolean(this.sink || this.smtpUrl);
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
    this.transport ??= createTransport(this.smtpUrl);
    try {
      await this.transport.sendMail({
        from: { name: 'Feelmii', address: CONTACT_EMAIL },
        to,
        ...letter,
      });
    } catch (error) {
      // Neither the address nor the letter: only that it went wrong, and how the mail server calls it.
      const code = (error as { code?: unknown }).code;
      this.logger.error(
        JSON.stringify({ event: 'mail.failed', code: typeof code === 'string' ? code : 'UNKNOWN' }),
      );
      throw new Error('Mail failed');
    }
  }
}
