import { DrawingsController } from './drawings.controller';

function setup(changed = true) {
  const drawing = { id: 'd1', coupleId: 'c1', senderUserId: 'aman', title: 'Aadha dil' };
  const reacted = jest.fn();
  const told = jest.fn();
  const pushed = jest.fn().mockResolvedValue(true);
  const inbox = jest.fn().mockResolvedValue({ created: true, notification: {}, unreadCount: 1 });
  const controller = new DrawingsController(
    { react: () => Promise.resolve({ drawing, changed }) } as never,
    { broadcastDrawingReaction: reacted, broadcastNotification: told } as never,
    { notifyDrawingReaction: inbox, sendAlertPush: pushed } as never,
  );
  return { controller, reacted, told, pushed, inbox };
}
const priya = { id: 'priya', email: '' };

describe('reacting to a drawing', () => {
  it('shows it to both, and rings the one who drew it', async () => {
    const { controller, reacted, told, pushed, inbox } = setup();
    await controller.react(priya, 'd1', { emoji: '❤️' });
    expect(reacted).toHaveBeenCalledWith('c1', { id: 'd1', fromUserId: 'priya', emoji: '❤️' });
    expect(told).toHaveBeenCalledWith('aman', expect.objectContaining({ unreadCount: 1 }));
    expect(pushed).toHaveBeenCalledWith(
      'aman',
      'drawing-reaction',
      expect.objectContaining({
        alertId: 'd1',
        route: '/drawing?drawingId=d1&source=notification',
      }),
    );
    inbox.mockResolvedValue({ created: false });
    await controller.react(priya, 'd1', { emoji: '❤️' });
    expect(pushed).toHaveBeenCalledTimes(1);
  });

  it('is quiet when it is taken back, and does nothing when nothing changed', async () => {
    const taken = setup();
    await taken.controller.react(priya, 'd1', {});
    expect(taken.reacted).toHaveBeenCalledWith('c1', {
      id: 'd1',
      fromUserId: 'priya',
      emoji: null,
    });
    expect(taken.pushed).not.toHaveBeenCalled();
    const same = setup(false);
    await same.controller.react(priya, 'd1', { emoji: '❤️' });
    expect(same.reacted).not.toHaveBeenCalled();
  });
});
