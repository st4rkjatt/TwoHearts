import { Logger } from '@nestjs/common';
import { createTransport } from 'nodemailer';
import { Mailer } from '../common/mailer';
import { MailRecoveryNotifier } from './recovery-notifier';

jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));

const NAMES = [
  'MAIL_SMTP_PASSWORD',
  'MAIL_SMTP_URL',
  'MAIL_SINK_DIR',
  'PASSWORD_RESET_BASE_URL',
  'INVITE_BASE_URL',
];

describe('the letter for a forgotten password', () => {
  const before = { ...process.env };
  beforeEach(() => {
    jest.clearAllMocks();
    for (const name of NAMES) delete process.env[name];
    process.env.PASSWORD_RESET_BASE_URL = 'https://api.example.test';
  });
  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...before };
  });

  it('comes from the company address, with only the mail server to set', async () => {
    const sendMail = jest.fn().mockResolvedValue({});
    jest.mocked(createTransport).mockReturnValue({ sendMail } as never);
    process.env.MAIL_SMTP_URL = 'smtps://mail.example.test:465';
    const notifier = new MailRecoveryNotifier(new Mailer());
    expect(notifier.ready).toBe(true);
    await notifier.deliver('asha@example.test', 'made-up-token');
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: { name: 'Feelmii', address: 'support@feelmii.com' },
        to: 'asha@example.test',
        text: expect.stringContaining('https://api.example.test/reset-password#t=made-up-token'),
      }),
    );
  });

  it('is not promised without a mail server', () => {
    expect(new MailRecoveryNotifier(new Mailer()).ready).toBe(false);
  });

  it('uses the support mailbox over TLS and preserves SMTP password punctuation', async () => {
    const sendMail = jest.fn().mockResolvedValue({});
    jest.mocked(createTransport).mockReturnValue({ sendMail } as never);
    process.env.NODE_ENV = 'production';
    process.env.MAIL_SINK_DIR = 'disabled-in-production';
    process.env.MAIL_SMTP_PASSWORD = 'example:/?#@+%&\n';
    process.env.MAIL_SMTP_URL = 'smtps://unused.example.test:465';
    const notifier = new MailRecoveryNotifier(new Mailer());
    expect(notifier.ready).toBe(true);
    await notifier.deliver('test@example.test', 'dummy');
    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'smtpout.secureserver.net',
        port: 465,
        secure: true,
        auth: { user: 'support@feelmii.com', pass: 'example:/?#@+%&' },
      }),
    );
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ from: { name: 'Feelmii', address: 'support@feelmii.com' } }),
    );
  });

  it('keeps the letter, recipient and credentials out of SMTP failure logs', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const sendMail = jest.fn().mockRejectedValue({ code: 'EAUTH', message: 'private details' });
    jest.mocked(createTransport).mockReturnValue({ sendMail } as never);
    process.env.MAIL_SMTP_PASSWORD = 'test-only';
    const notifier = new MailRecoveryNotifier(new Mailer());
    await expect(notifier.deliver('test@example.test', 'dummy')).rejects.toThrow('Mail failed');
    expect(error.mock.calls).toEqual([[JSON.stringify({ event: 'mail.failed', code: 'EAUTH' })]]);
  });

  it('stays off for an empty secret even with a sink configured in production', () => {
    process.env.NODE_ENV = 'production';
    process.env.MAIL_SINK_DIR = 'disabled-in-production';
    process.env.MAIL_SMTP_PASSWORD = '  \n';
    expect(new MailRecoveryNotifier(new Mailer()).ready).toBe(false);
  });
});
