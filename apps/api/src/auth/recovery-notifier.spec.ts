import { createTransport } from 'nodemailer';
import { Mailer } from '../common/mailer';
import { MailRecoveryNotifier } from './recovery-notifier';

jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));

const NAMES = ['MAIL_SMTP_URL', 'MAIL_SINK_DIR', 'PASSWORD_RESET_BASE_URL', 'INVITE_BASE_URL'];

describe('the letter for a forgotten password', () => {
  const before = { ...process.env };
  beforeEach(() => {
    for (const name of NAMES) delete process.env[name];
    process.env.PASSWORD_RESET_BASE_URL = 'https://api.example.test';
  });
  afterAll(() => {
    process.env = before;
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
});
