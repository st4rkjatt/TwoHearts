import { InMemoryExperimentsRepository } from './experiments.repository';
import { ExperimentsService } from './experiments.service';

const me = { id: 'priya', email: '' };
const you = { id: 'aarav', email: '' };
const id = (n: number) => `synthetic-action-${n}`;

function build(on = 'door-hug,daily-question,our-week') {
  process.env.EXPERIMENTS = on;
  let unpair: (coupleId: string) => unknown = () => undefined;
  const told: Array<[string, string, unknown]> = [];
  const drawings: Array<{ id: string; createdAt: Date; senderUserId: string }> = [];
  const service = new ExperimentsService(
    {
      onUnpaired: (listener: typeof unpair) => (unpair = listener),
      getMyCouple: async (user: { id: string }) => ({
        id: 'c1',
        status: 'connected',
        partner: { id: user.id === me.id ? you.id : me.id },
      }),
    } as never,
    new InMemoryExperimentsRepository(),
    { tellMember: (...said: unknown[]) => told.push(said as never) } as never,
    { list: async () => drawings } as never,
    { list: async () => ({ mine: [], partner: [] }) } as never,
  );
  service.onModuleInit();
  return { service, told, drawings, unpair: () => unpair('c1') };
}

afterEach(() => {
  delete process.env.EXPERIMENTS;
  jest.useRealTimers();
});

it('does not exist unless it was switched on', async () => {
  const { service } = build('');
  await expect(service.hugs(me)).rejects.toThrow('Not Found');
  await expect(service.question(me, '2026-12-27', 'en')).rejects.toThrow('Not Found');
  await expect(service.week(me, '2026-12-27', 'en')).rejects.toThrow('Not Found');
});

describe('a hug left at the door', () => {
  it('waits once, plays on one phone only, and tells nobody of a no', async () => {
    const { service, told } = build();
    await service.leaveHug(me, id(1));
    await service.leaveHug(me, id(2));
    const { forMe } = await service.hugs(you);
    expect((await service.hugs(me)).mine?.id).toBe(forMe!.id);
    // One's own hug cannot be accepted by oneself.
    expect(await service.answerHug(me, forMe!.id, true)).toEqual({ play: false });
    const phones = await Promise.all([
      service.answerHug(you, forMe!.id, true),
      service.answerHug(you, forMe!.id, true),
    ]);
    expect(phones.filter(({ play }) => play)).toHaveLength(1);

    await service.leaveHug(me, id(3));
    told.length = 0;
    await service.answerHug(you, (await service.hugs(you)).forMe!.id, false);
    expect(told).toEqual([[me.id, 'hug:door', { coupleId: 'c1' }]]);
  });

  it('ends when it is taken back, after a day, and with the couple', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-27T10:00:00Z') });
    const { service, unpair } = build();
    await service.leaveHug(me, id(1));
    const first = (await service.hugs(you)).forMe!;
    await service.takeHugBack(me, first.id);
    expect(await service.answerHug(you, first.id, true)).toEqual({ play: false });
    await service.leaveHug(me, id(2));
    jest.setSystemTime(new Date('2026-12-28T10:00:00Z'));
    expect((await service.hugs(you)).forMe).toBeNull();
    await service.leaveHug(me, id(3));
    await unpair();
    expect((await service.hugs(you)).forMe).toBeNull();
  });
});

describe('the question of the day', () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-27T10:00:00Z') }));
  const day = '2026-12-27';

  it('shows the other answer only to who answered, and lets nobody rewrite theirs after', async () => {
    const { service } = build();
    await service.answerQuestion(you, day, 'the rain', 'en');
    const before = await service.question(me, day, 'en');
    expect(before.partner).toEqual({ answered: true });
    expect(JSON.stringify(before)).not.toContain('the rain');
    const after = await service.answerQuestion(me, day, 'your call', 'en');
    expect(after).toMatchObject({ mine: 'your call', partner: { answer: 'the rain' } });
    await expect(service.answerQuestion(me, day, 'something else', 'en')).rejects.toThrow(
      'already',
    );
    await expect(service.answerQuestion(me, day, 'your call', 'en')).resolves.toBeTruthy();
  });

  it('asks both the same on the same date, takes a late answer, and refuses an old day', async () => {
    const { service } = build();
    const [one, two] = [
      await service.question(me, day, 'en'),
      await service.question(you, day, 'hi'),
    ];
    expect(one.question.id).toBe(two.question.id);
    expect(one.question.text).not.toBe(two.question.text);
    await expect(service.answerQuestion(me, '2026-12-25', 'late', 'en')).resolves.toBeTruthy();
    await expect(service.question(me, '2026-12-28', 'en')).resolves.toBeTruthy();
    await expect(service.question(me, '2026-12-20', 'en')).rejects.toThrow('over');
  });
});

it('shows a week of what both can see, says when it is empty, and leaves out half-told answers', async () => {
  jest.useFakeTimers({ now: new Date('2026-12-27T10:00:00Z') });
  const { service, drawings } = build();
  expect(await service.week(me, '2026-12-27', 'en')).toMatchObject({
    from: '2026-12-21',
    empty: true,
  });
  drawings.push(
    { id: 'new', createdAt: new Date('2026-12-26T10:00:00Z'), senderUserId: 'aarav' },
    { id: 'old', createdAt: new Date('2026-12-01T10:00:00Z'), senderUserId: 'aarav' },
  );
  await service.answerQuestion(you, '2026-12-27', 'only mine so far', 'en');
  const week = await service.week(me, '2026-12-27', 'en');
  expect(week.drawings.map((drawing) => drawing.id)).toEqual(['new']);
  expect(JSON.stringify(week)).not.toContain('only mine');
  expect(week.empty).toBe(false);
});
