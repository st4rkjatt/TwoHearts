import { AdminServerController } from './admin-server.controller';

/** Only the database matters here. */
function build(command: jest.Mock) {
  const stats = jest.fn().mockResolvedValue({ dataSize: 1024 * 1024, indexSize: 0 });
  const connected = { getStatus: () => ({ status: 'connected' }) };
  const parts = [connected, {}, {}, {}, {}, {}, { db: { command, stats } }];
  const controller = Reflect.construct(AdminServerController, parts) as unknown as {
    database(): Promise<{ status: string; pingMs?: number; sizeMb?: number }>;
  };
  return { ask: () => controller.database(), stats };
}

describe('what the Server page says about the database', () => {
  afterEach(() => jest.useRealTimers());

  it('asks without the timeout of the driver, which can hand an answer to somebody else', async () => {
    const command = jest.fn().mockResolvedValue({ ok: 1 });
    const { ask } = build(command);
    await expect(ask()).resolves.toMatchObject({ status: 'connected', sizeMb: 1 });
    expect(command.mock.calls).toEqual([[{ ping: 1 }]]);
  });

  it('waits five seconds for a database that says nothing, and asks it no more', async () => {
    jest.useFakeTimers();
    const { ask, stats } = build(jest.fn(() => new Promise(() => undefined)));
    const answer = ask();
    await jest.advanceTimersByTimeAsync(5000);
    await expect(answer).resolves.toEqual({ status: 'error' });
    expect(stats).not.toHaveBeenCalled();
  });
});
