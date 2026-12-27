import { ForbiddenException } from '@nestjs/common';

import { DrawingsController } from './drawings.controller';

const user = { id: 'priya', email: '' };
function setup(over: { drawing?: boolean; partner?: Error } = {}) {
  const told: unknown[][] = [];
  const pushed: unknown[][] = [];
  const controller = new DrawingsController(
    {
      partnerFor: () =>
        over.partner
          ? Promise.reject(over.partner)
          : Promise.resolve({ coupleId: 'c1', partnerId: 'aman' }),
    } as never,
    {
      isUserDrawing: () => Promise.resolve(over.drawing ?? false),
      tellMember: (...args: unknown[]) => told.push(args),
    } as never,
    { sendAlertPush: (...args: unknown[]) => Promise.resolve(pushed.push(args)) } as never,
  );
  return { controller, told, pushed };
}

describe('asking the partner to come and draw', () => {
  afterEach(() => jest.useRealTimers());

  it('tells their screen and their phone, once a minute at most', async () => {
    jest.useFakeTimers({ now: Date.parse('2026-12-27T10:00:00Z') });
    const { controller, told, pushed } = setup();
    await controller.invite(user);
    await controller.invite(user);
    expect(told).toEqual([
      [
        'aman',
        'drawing:invited',
        { coupleId: 'c1', fromUserId: 'priya', expiresAt: '2026-12-27T10:10:00.000Z' },
      ],
    ]);
    expect(pushed).toHaveLength(1);
    expect(pushed[0]).toMatchObject(['aman', 'draw-invite', { route: '/drawing', tag: 'draw:c1' }]);
    jest.advanceTimersByTime(61_000);
    await controller.invite(user);
    expect(told).toHaveLength(2);
  });

  it('says nothing to someone who is on the canvas already', async () => {
    const { controller, told, pushed } = setup({ drawing: true });
    await expect(controller.invite(user)).resolves.toMatchObject({ success: true });
    expect([told, pushed]).toEqual([[], []]);
  });

  it('needs a partner', async () => {
    const { controller } = setup({ partner: new ForbiddenException('Connect first') });
    await expect(controller.invite(user)).rejects.toThrow(ForbiddenException);
  });
});
