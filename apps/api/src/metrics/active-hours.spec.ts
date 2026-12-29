import { ActiveHours, hourOf, InMemoryActiveHours } from './active-hours';

const at = (time: string) => new Date(`2026-12-28T${time}Z`);

it('begins an hour where a clock in India does', () => {
  // 15:29 and 15:30 are 20:59 and 21:00 there.
  expect(hourOf(at('15:29:59')).toISOString()).toBe('2026-12-28T14:30:00.000Z');
  expect(hourOf(at('15:30:00')).toISOString()).toBe('2026-12-28T15:30:00.000Z');
});

it('counts a person once in each hour they are there', async () => {
  const hours = new ActiveHours(new InMemoryActiveHours());
  hours.seen(at('10:40:00'));
  hours.seen(at('10:55:00'), at('10:40:00'));
  hours.seen(at('11:10:00'), at('10:55:00'));
  // They stay over the full hour; somebody else was away since yesterday.
  hours.seen(at('11:31:00'), at('11:25:00'));
  hours.seen(at('11:40:00'), new Date('2026-12-27T09:00:00Z'));
  hours.askWhoIsHere(async () => 1);
  const day = await hours.lastDay(at('12:10:00'));
  expect(day).toMatchObject({ now: 1, countedSince: '2026-12-28T10:30:00.000Z' });
  expect(day.hours).toHaveLength(24);
  expect(day.hours.slice(-3)).toEqual([
    { at: '2026-12-28T09:30:00.000Z' },
    { at: '2026-12-28T10:30:00.000Z', people: 1 },
    { at: '2026-12-28T11:30:00.000Z', people: 2 },
  ]);
});

it('knows an empty hour from one before the counting began, and counts who is still there', async () => {
  const hours = new ActiveHours(new InMemoryActiveHours());
  hours.seen(at('02:00:00'));
  hours.askWhoIsHere(async () => 3);
  const { hours: shown } = await hours.lastDay(at('05:00:00'));
  expect(shown.slice(-4)).toEqual([
    { at: '2026-12-28T01:30:00.000Z', people: 1 },
    { at: '2026-12-28T02:30:00.000Z', people: 0 },
    { at: '2026-12-28T03:30:00.000Z', people: 0 },
    // Three came earlier and never left: their next connection is still to come.
    { at: '2026-12-28T04:30:00.000Z', people: 3 },
  ]);
  const later = await hours.lastDay(new Date('2026-12-30T05:00:00Z'));
  expect(later).not.toHaveProperty('countedSince');
  expect(later.hours[0]).toEqual({ at: '2026-12-29T05:30:00.000Z', people: 0 });
});

it('never disturbs the app when it cannot be written', async () => {
  const store = new InMemoryActiveHours();
  jest.spyOn(store, 'addOne').mockRejectedValue(new Error('db down'));
  expect(() => new ActiveHours(store).seen(at('10:00:00'))).not.toThrow();
  await new Promise((resolve) => setImmediate(resolve));
});
