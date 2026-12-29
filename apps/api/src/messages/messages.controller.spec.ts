import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { InMemoryAppNotificationsRepository } from '../notifications/app-notification.repository';
import { NotificationsService } from '../notifications/notifications.service';
import { ClearMessagesDto, DeleteMessageDto, ListMessagesDto } from './message.dto';
import { MessagesController } from './messages.controller';
import { MessagesGateway } from './messages.gateway';

const message = { id: 'm1', coupleId: 'c1', senderUserId: 'a', content: 'new words' };
const me = { id: 'a', email: '' };

function setup(service: object) {
  const sent: Array<{ rooms: string[]; except: string[]; event: string; payload: unknown }> = [];
  const target = (rooms: string[], except: string[] = []) => ({
    except: (more: string[]) => target(rooms, more),
    emit: (event: string, payload: unknown) => sent.push({ rooms, except, event, payload }),
  });
  const gateway = new MessagesGateway({} as never, {} as never);
  Object.assign(gateway, { server: { to: (room: string) => target([room]) } });
  const inbox = new InMemoryAppNotificationsRepository();
  const notifications = new NotificationsService({} as never, inbox);
  const controller = new MessagesController(service as never, gateway, {} as never, notifications);
  const notify = (messageId: string) =>
    notifications.notifyMessageSent({
      recipientUserId: 'b',
      actorUserId: 'a',
      coupleId: 'c1',
      messageId,
      kind: 'chat',
      content: 'old words',
    });
  return { controller, notifications, notify, sent };
}

describe('MessagesController edit, delete and clear', () => {
  it('sends an edit to everyone but the one who took the message off their side', async () => {
    const { controller, notifications, notify, sent } = setup({
      edit: async () => message,
      hiddenFor: async () => ['b'],
    });
    await notify('m1');
    await controller.edit(me, 'm1', { content: 'new words' });
    expect(sent).toMatchObject([
      { except: [expect.stringContaining('b')], event: 'message:updated' },
    ]);
    expect((await notifications.listInbox('b')).notifications[0]!.body).toBe('new words');
  });

  it('says that something came, never sealed words', async () => {
    const sealed = { ...message, content: 'Update the app', sealed: 'closed', kind: 'chat' };
    const { controller, notifications, sent } = setup({
      send: async () => ({ created: true, message: sealed }),
    });
    Object.assign(controller, { couples: { getMyCouple: async () => ({ partner: { id: 'b' } }) } });
    await controller.send(me, {} as never);
    expect((await notifications.listInbox('b')).notifications[0]!.body).toBe(
      'Open Chat to read it',
    );
    expect(sent[0]).toMatchObject({ event: 'message:created', payload: { sealed: 'closed' } });
  });

  it('leads from a message and its reaction to Talk, and from a love note to its own page', async () => {
    for (const [kind, page, route] of [
      ['chat', '/talk', '/talk'],
      ['love-note', '/chat', '/chat?kind=love-note&messageId=m1'],
    ] as const) {
      const one = { ...message, kind };
      const { controller, notifications } = setup({
        send: async () => ({ created: true, message: one }),
        setReaction: async () => one,
        hiddenFor: async () => [],
      });
      Object.assign(controller, {
        couples: { getMyCouple: async () => ({ partner: { id: 'b' } }) },
      });
      const push = jest.spyOn(notifications, 'sendAlertPush').mockResolvedValue(undefined as never);
      await controller.send(me, {} as never);
      expect((await notifications.listInbox('b')).notifications[0]!.targetRoute).toBe(page);
      await controller.react({ id: 'b', email: '' }, 'm1', { emoji: '❤️' });
      expect(push.mock.calls.map(([to, , { route: tapped }]) => [to, tapped])).toEqual([
        ['b', route],
        ['a', route],
      ]);
    }
  });

  it('tells only my phones when it is off my side, and both when it is gone for both', async () => {
    const { controller, notifications, notify, sent } = setup({
      remove: async () => ({ coupleId: 'c1', id: 'm1' }),
    });
    await notify('m1');
    await controller.remove(me, 'm1', { scope: 'me' });
    expect(sent.map(({ event }) => event)).toEqual(['message:removed']);
    expect(sent[0]!.rooms[0]).toContain('a');
    expect(await notifications.unreadCount('b')).toBe(1);
    await controller.remove(me, 'm1', { scope: 'both' });
    expect(sent[1]!.rooms[0]).toContain('c1');
    // The inbox quoted its words.
    expect(await notifications.unreadCount('b')).toBe(0);
    expect(sent[2]).toMatchObject({ event: 'notification:read', payload: { unreadCount: 0 } });
  });

  it('clears the quoted words of all that went, and no others', async () => {
    const { controller, notifications, notify, sent } = setup({
      clear: async () => ({ coupleId: 'c1', upTo: 'then', erased: ['m1', 'm2'] }),
    });
    for (const id of ['m1', 'm2', 'm3']) await notify(id);
    await controller.clear(me, { scope: 'both', upTo: 'then' });
    expect(sent[0]).toMatchObject({
      event: 'message:removed',
      payload: { coupleId: 'c1', upTo: 'then' },
    });
    expect(await notifications.unreadCount('b')).toBe(1);
  });

  it('accepts only the two scopes and real times', async () => {
    const errors = async (type: new () => object, value: object) =>
      (await validate(plainToInstance(type, value))).length;
    expect(await errors(DeleteMessageDto, { scope: 'both' })).toBe(0);
    expect(await errors(DeleteMessageDto, {})).toBe(1);
    expect(await errors(ClearMessagesDto, { scope: 'me', upTo: '2026-12-23T10:00:00.000Z' })).toBe(
      0,
    );
    expect(await errors(ClearMessagesDto, { scope: 'all', upTo: 'yesterday' })).toBe(2);
    expect(await errors(ListMessagesDto, { since: 'x' })).toBe(1);
  });

  it('tells both phones of what was seen, once', async () => {
    let isNew = true;
    const { controller, sent } = setup({
      markSeen: async () => ({ coupleId: 'c1', userId: 'a', upTo: 'then', isNew }),
    });
    await controller.seen(me, { upTo: 'then' });
    isNew = false;
    expect(await controller.seen(me, { upTo: 'then' })).toEqual({
      success: true,
      data: { upTo: 'then' },
    });
    expect(sent).toMatchObject([
      { event: 'message:seen', payload: { coupleId: 'c1', userId: 'a', upTo: 'then' } },
    ]);
    expect(sent[0]!.rooms[0]).toContain('c1');
  });
});
