import { countByDay, indiaDayOf, lastIndiaDays, startOfIndiaDay } from './india-days';

it('changes the day when a clock in India does', () => {
  // 18:29 and 18:30 are 23:59 and 0:00 there.
  expect(indiaDayOf(new Date('2026-12-28T18:29:59Z'))).toBe('2026-12-28');
  expect(indiaDayOf(new Date('2026-12-28T18:30:00Z'))).toBe('2026-12-29');
  expect(startOfIndiaDay('2026-12-29').toISOString()).toBe('2026-12-28T18:30:00.000Z');
});

it('names the last days with today at the end, also over a new year', () => {
  expect(lastIndiaDays(3, new Date('2026-12-31T19:00:00Z'))).toEqual([
    '2026-12-30',
    '2026-12-31',
    '2027-01-01',
  ]);
});

it('counts what falls on each day', () => {
  const at = ['2026-12-28T18:29:59Z', '2026-12-28T18:30:00Z', '2026-12-29T10:00:00Z'];
  expect([...countByDay(at.map((time) => new Date(time)))]).toEqual([
    ['2026-12-28', 1],
    ['2026-12-29', 2],
  ]);
});
