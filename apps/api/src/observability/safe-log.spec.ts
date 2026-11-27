import { sanitizeLogContext } from './safe-log';

describe('sanitizeLogContext', () => {
  it('redacts credentials and private feature content', () => {
    expect(
      sanitizeLogContext({
        event: 'message.created',
        token: 'synthetic-token',
        password: 'synthetic-password',
        content: 'private note',
        coupleId: 'synthetic-couple',
      }),
    ).toEqual({
      event: 'message.created',
      token: '[REDACTED]',
      password: '[REDACTED]',
      content: '[REDACTED]',
      coupleId: 'synthetic-couple',
    });
  });
});
