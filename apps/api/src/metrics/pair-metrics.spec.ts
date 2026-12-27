import { InMemoryPairStore, PairMetrics } from './pair-metrics';

const HOUR = 60 * 60 * 1000;
const start = Date.parse('2026-12-01T09:00:00Z');
const at = (hours: number) => new Date(start + hours * HOUR);
const settle = () => new Promise((resolve) => setImmediate(resolve));

function build() {
  const store = new InMemoryPairStore();
  const metrics = new PairMetrics(store);
  const step = async (work: () => void) => {
    work();
    await settle();
  };
  return { store, metrics, step };
}

beforeEach(() => (process.env.PRODUCT_METRICS = 'on'));
afterEach(() => delete process.env.PRODUCT_METRICS);

it('counts a pair once, however often the two write, and only if both did', async () => {
  const { metrics, step, store } = build();
  for (const pair of ['a', 'b']) {
    await step(() => metrics.invited(pair, `owner-${pair}`, at(0)));
    await step(() => metrics.connected(pair, `owner-${pair}`, at(1)));
  }
  for (let i = 0; i < 5; i += 1) await step(() => metrics.gesture('a', 'one', at(2)));
  await step(() => metrics.gesture('a', 'two', at(3)));
  await step(() => metrics.gesture('b', 'one', at(2)));
  const report = await metrics.report(at(48).getTime());
  expect(report.invites).toEqual({ counted: 2, connectedWithin24h: 2 });
  expect(report.exchanges).toEqual({ counted: 2, within24h: 1 });
  // Once both took part, nobody's id is needed for it.
  expect(JSON.stringify(await store.find('a'))).not.toMatch(/"one"|"two"/);
});

it('counts the first invite of a person, and none before its day is over', async () => {
  const { metrics, step } = build();
  await step(() => metrics.invited('first', 'owner', at(0)));
  await step(() => metrics.invited('second', 'owner', at(2)));
  await step(() => metrics.connected('second', 'owner', at(3)));
  expect((await metrics.report(at(10).getTime())).invites.counted).toBe(0);
  expect((await metrics.report(at(30).getTime())).invites).toEqual({
    counted: 1,
    connectedWithin24h: 0,
  });
});

it('asks for both on day 7, not on day 3 or 9', async () => {
  const { metrics, step } = build();
  await step(() => metrics.connected('a', 'owner', at(0)));
  await step(() => metrics.opened('a', 'one', at(3 * 24)));
  await step(() => metrics.opened('a', 'two', at(7 * 24 + 1)));
  expect((await metrics.report(at(9 * 24).getTime())).day7).toEqual({ counted: 1, bothActive: 0 });
  await step(() => metrics.opened('a', 'one', at(7 * 24 + 5)));
  expect((await metrics.report(at(9 * 24).getTime())).day7).toEqual({ counted: 1, bothActive: 1 });
});

it('writes nothing while it is off', async () => {
  delete process.env.PRODUCT_METRICS;
  const { metrics, step, store } = build();
  await step(() => metrics.connected('a', 'owner', at(0)));
  expect(await store.all()).toEqual([]);
});
