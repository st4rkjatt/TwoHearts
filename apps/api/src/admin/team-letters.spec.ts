import { InMemoryCouplesRepository } from '../couples/couples.repository';
import { InMemoryAppNotificationsRepository } from '../notifications/app-notification.repository';
import { InMemoryNotificationDeviceRepository } from '../notifications/notification-device.repository';
import { NotificationsService } from '../notifications/notifications.service';
import { InMemoryUsersRepository } from '../users/users.repository';
import { AnnouncementsService, InMemoryAnnouncements } from './announcements';
import { InMemoryReminder, PartnerReminder } from './partner-reminder';
import { TeamLetters } from './team-letters';

const DAY = 24 * 60 * 60 * 1000;
/** Half past seven in the evening in India. */
const EVENING = new Date('2026-12-28T14:00:00Z');

function build() {
  const users = new InMemoryUsersRepository();
  const couples = new InMemoryCouplesRepository();
  const inbox = new InMemoryAppNotificationsRepository();
  const notifications = new NotificationsService(new InMemoryNotificationDeviceRepository(), inbox);
  const rang: string[] = [];
  jest.spyOn(notifications, 'ringFromTeam').mockImplementation(async (userId) => {
    rang.push(userId);
    return true;
  });
  const gateway = { broadcastNotification: jest.fn() };
  const letters = new TeamLetters(notifications, gateway as never);
  const news = new AnnouncementsService(new InMemoryAnnouncements(), users, couples, letters);
  const settings = new InMemoryReminder();
  const reminder = new PartnerReminder(settings, users, couples, letters);
  const join = async (name: string, daysAgo = 0) => {
    const { id } = await users.create({
      email: `${name}@example.test`,
      displayName: name,
      passwordHash: 'x',
    } as never);
    // The store keeps its own objects; the day somebody joined cannot be changed from outside.
    const kept = (users as unknown as { users: Map<string, object> }).users;
    kept.set(id, { ...kept.get(id), createdAt: new Date(+EVENING - daysAgo * DAY) });
    return id;
  };
  /** Straight into the store: how two people find each other is tested elsewhere. */
  const pair = (one: string, other: string, status = 'connected') =>
    (couples as unknown as { couples: Map<string, object> }).couples.set(`${one}-${other}`, {
      id: `${one}-${other}`,
      userIds: [one, other],
      status,
      connectedAt: EVENING,
    });
  const kinds = async (userId: string) =>
    (await inbox.listForUser(userId, 50, 'all')).notifications.map(({ kind }) => kind);
  return { users, inbox, letters, news, settings, reminder, join, pair, kinds, rang, gateway };
}

const HELLO = { title: 'New rooms', text: 'A rooftop is here.' };

describe('what the team sends', () => {
  afterEach(() => jest.restoreAllMocks());

  it('arrives once, however often it is sent', async () => {
    const t = build();
    const asha = await t.join('asha');
    const letter = { kind: 'warning', id: 'w1', title: 'From us', body: 'Please stop.' } as const;
    expect(await t.letters.send(asha, letter)).toBe(true);
    expect(await t.letters.send(asha, letter)).toBe(false);
    expect(t.rang).toEqual([asha]);
    expect(t.gateway.broadcastNotification).toHaveBeenCalledTimes(1);
    expect(await t.letters.unreadWarnings(asha)).toEqual(new Set(['w1']));
    await t.inbox.markAllRead(asha, new Date());
    expect((await t.letters.unreadWarnings(asha)).size).toBe(0);
  });

  it('is written to the inbox also when the phone cannot be rung', async () => {
    const t = build();
    const asha = await t.join('asha');
    jest.spyOn(t.letters['notifications'], 'ringFromTeam').mockRejectedValue(new Error('no net'));
    const letter = { kind: 'news', id: 'n1', title: 'Hello', body: 'There' } as const;
    expect(await t.letters.send(asha, letter)).toBe(true);
    expect(await t.kinds(asha)).toEqual(['news']);
  });

  it('goes to everybody step by step, once each, and says how many', async () => {
    const t = build();
    const people: string[] = [];
    for (let i = 0; i < 230; i++) people.push(await t.join(`p${i}`));
    let one = await t.news.begin('Owner', { ...HELLO, audience: 'everyone' });
    expect(one).toMatchObject({ state: 'sending', total: 230, reached: 0 });
    expect(t.rang).toHaveLength(0);
    one = await t.news.step(one.id);
    expect(one).toMatchObject({ state: 'sending', reached: 100 });
    // Somebody new in the middle of it: news from before they came is not for them.
    const late = await t.join('late');
    // The page was open twice: both ask for the same step.
    await Promise.all([t.news.step(one.id), t.news.step(one.id)]);
    while (one.state === 'sending') one = await t.news.step(one.id);
    expect(one).toMatchObject({ state: 'sent', reached: 230 });
    expect(new Set(t.rang)).toEqual(new Set(people));
    expect(t.rang).toHaveLength(230);
    expect(await t.kinds(late)).toEqual([]);
    expect((await t.news.step(one.id)).reached).toBe(230);
  });

  it('reaches only whom it is for, and nobody who is kept out', async () => {
    const t = build();
    const [asha, bina, chetan, diya, esha] = [
      await t.join('asha'),
      await t.join('bina'),
      await t.join('chetan'),
      await t.join('diya'),
      await t.join('esha'),
    ];
    t.pair(asha, bina);
    await t.users.updateById(diya, { suspendedAt: new Date() });
    await t.users.updateById(esha, { switchedOffAt: new Date() } as never);
    const send = async (audience: 'paired' | 'alone' | 'everyone') => {
      t.rang.length = 0;
      await t.news.step((await t.news.begin('Owner', { ...HELLO, audience })).id);
      return [...t.rang].sort();
    };
    expect(await t.news.sizes()).toEqual({ everyone: 5, paired: 2, alone: 3 });
    expect(await send('paired')).toEqual([asha, bina].sort());
    expect(await send('alone')).toEqual([chetan]);
    expect(await send('everyone')).toEqual([asha, bina, chetan].sort());
  });

  it('can be taken back out of every inbox, also in the middle', async () => {
    const t = build();
    const people: string[] = [];
    for (let i = 0; i < 120; i++) people.push(await t.join(`p${i}`));
    const { id } = await t.news.begin('Owner', { ...HELLO, audience: 'everyone' });
    await t.news.step(id);
    expect(await t.news.takeBack(id)).toMatchObject({ state: 'taken-back', reached: 100 });
    expect(await t.news.step(id)).toMatchObject({ state: 'taken-back', reached: 100 });
    for (const person of people) expect(await t.kinds(person)).toEqual([]);
    await expect(t.news.takeBack(id)).rejects.toThrow('already');
    await expect(t.news.step('nothing')).rejects.toThrow('does not exist');
  });
});

describe('the partner reminder', () => {
  afterEach(() => jest.restoreAllMocks());

  it('sends nothing until somebody turns it on, and only in the evening', async () => {
    const t = build();
    await t.join('asha', 2);
    expect(await t.reminder.look(EVENING)).toBeUndefined();
    await t.reminder.turn(true, 'Owner');
    for (const time of ['00:30', '12:20', '15:40']) {
      expect(await t.reminder.look(new Date(`2026-12-28T${time}:00Z`))).toBeUndefined();
    }
    expect(t.rang).toHaveLength(0);
    expect(await t.reminder.look(EVENING)).toBe(1);
    // Once a day, also when two servers look at the same time.
    expect(await t.reminder.look(new Date(+EVENING + 60_000))).toBeUndefined();
    expect(await t.reminder.state()).toMatchObject({ on: true, day: '2026-12-28', reached: 1 });
    await t.reminder.turn(false, 'Owner');
    expect(await t.reminder.look(new Date(+EVENING + DAY))).toBeUndefined();
  });

  it('asks twice at most, and never who has or had a partner', async () => {
    const t = build();
    const asha = await t.join('asha', 0.5);
    const [bina, chetan] = [await t.join('bina', 2), await t.join('chetan', 2)];
    const [diya, esha] = [await t.join('diya', 2), await t.join('esha', 2)];
    const long = await t.join('long-ago', 60);
    t.pair(bina, chetan);
    t.pair(diya, esha, 'unpaired');
    await t.reminder.turn(true, 'Owner');
    for (let day = 0; day < 30; day++) await t.reminder.look(new Date(+EVENING + day * DAY));
    expect(t.rang).toEqual([asha, asha]);
    expect(await t.kinds(asha)).toEqual(['nudge', 'nudge']);
    for (const other of [bina, chetan, diya, esha, long]) expect(await t.kinds(other)).toEqual([]);
  });
});
