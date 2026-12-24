import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { MoodDayParams, SetMoodDayDto } from './mood-days.controller';
import { InMemoryMoodDaysRepository } from './mood-days.repository';
import { MoodDaysService } from './mood-days.service';

const auth = (id: string) => ({ id, email: `${id}@example.test` });
const DAY = 24 * 60 * 60 * 1000;
const day = (ago: number) => new Date(Date.now() - ago * DAY).toISOString().slice(0, 10);

function build() {
  const told: unknown[] = [];
  let unpaired: (coupleId: string) => unknown = () => undefined;
  const repository = new InMemoryMoodDaysRepository();
  const couples = {
    onUnpaired: (listener: typeof unpaired) => (unpaired = listener),
    getMyCouple: async ({ id }: { id: string }) =>
      id === 'stranger'
        ? null
        : id === 'waiting'
          ? { id: 'c2', status: 'pending' }
          : { id: 'c1', status: 'connected', partner: { id: id === 'a' ? 'b' : 'a' } },
  };
  const service = new MoodDaysService(couples as never, repository, {
    broadcastMoodDay: (coupleId: string, payload: unknown) => told.push([coupleId, payload]),
  } as never);
  service.onModuleInit();
  return { service, repository, told, unpair: () => unpaired('c1') };
}

describe('the mood of each day', () => {
  it('is kept for the day, changes when said again, and reaches the other phone', async () => {
    const { service, told } = build();
    await service.set(auth('a'), day(0), 'happy');
    await service.set(auth('a'), day(0), 'tired');
    await service.set(auth('b'), day(0), 'sad');
    expect(await service.list(auth('b'))).toEqual({
      mine: [{ day: day(0), mood: 'sad' }],
      partner: [{ day: day(0), mood: 'tired' }],
    });
    expect(told[1]).toEqual(['c1', { userId: 'a', day: day(0), mood: 'tired' }]);
  });

  it('lists the latest day first and forgets what is older than two months', async () => {
    const { service, repository } = build();
    for (const [ago, mood] of [
      [61, 'angry'],
      [6, 'sad'],
      [2, 'happy'],
      [4, 'calm'],
    ] as const)
      await repository.set({ coupleId: 'c1', userId: 'a', day: day(ago), mood });
    expect((await service.list(auth('b'))).partner.map((d) => d.mood)).toEqual([
      'happy',
      'calm',
      'sad',
    ]);
  });

  it('only takes today, wherever on earth that is', async () => {
    const { service } = build();
    await service.set(auth('a'), day(1), 'calm');
    await service.set(auth('a'), day(-1), 'calm');
    await expect(service.set(auth('a'), day(2), 'calm')).rejects.toThrow('today');
    await expect(service.set(auth('a'), day(-2), 'calm')).rejects.toThrow('today');
  });

  it('is only for two who are connected, and goes when they part', async () => {
    const { service, repository, unpair } = build();
    for (const who of ['stranger', 'waiting']) {
      await expect(service.set(auth(who), day(0), 'calm')).rejects.toThrow('partner');
      await expect(service.list(auth(who))).rejects.toThrow('partner');
    }
    await service.set(auth('a'), day(0), 'calm');
    await unpair();
    expect(await repository.since('c1', '2000-01-01')).toEqual([]);
  });

  it('refuses a mood or a day that is none', () => {
    const wrong = (type: new () => object, value: object) =>
      validateSync(plainToInstance(type, value)).length;
    expect(wrong(SetMoodDayDto, { mood: 'happy' })).toBe(0);
    expect(wrong(SetMoodDayDto, { mood: 'furious' })).toBe(1);
    expect(wrong(MoodDayParams, { day: '2026-12-24' })).toBe(0);
    for (const bad of ['2026-13-01', '24-12-2026', { $gt: '' }])
      expect(wrong(MoodDayParams, { day: bad })).toBe(1);
  });
});
