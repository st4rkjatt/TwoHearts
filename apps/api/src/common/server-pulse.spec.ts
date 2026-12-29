import { ServerPulse } from './server-pulse';

const MINUTE = 60_000;

describe('how the server did in the last hour', () => {
  it('counts requests, our failures and refused ones, and forgets after an hour', () => {
    const pulse = new ServerPulse();
    const now = 1_000_000 * MINUTE;
    expect(pulse.lastHour(now)).toMatchObject({ requests: 0, errors: 0, refused: 0 });
    expect(pulse.lastHour(now)).not.toHaveProperty('averageMs');
    pulse.add(200, 10, now - 58 * MINUTE);
    pulse.add(404, 20, now);
    pulse.add(500, 90, now);
    pulse.add(429, 0, now);
    const hour = pulse.lastHour(now);
    expect(hour).toMatchObject({ requests: 4, errors: 1, refused: 1, averageMs: 30 });
    expect(hour.slowestMs).toBe(90);
    expect(hour.columns).toHaveLength(12);
    expect(hour.columns.map(({ requests }) => requests)).toEqual([1, ...Array(10).fill(0), 3]);
    expect(pulse.lastHour(now + 5 * MINUTE).requests).toBe(3);
    expect(pulse.lastHour(now + 60 * MINUTE).requests).toBe(0);
  });

  it('keeps an hour and no more, however long the server runs', () => {
    const pulse = new ServerPulse();
    for (let minute = 0; minute < 600; minute++) pulse.add(200, 1, minute * MINUTE);
    expect((pulse as unknown as { minutes: unknown[] }).minutes).toHaveLength(60);
  });
});
