import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { AskDeletionDto } from './account-deletion.controller';
import { InMemoryAccountDeletionRepository } from './account-deletion.repository';
import { AccountDeletionService } from './account-deletion.service';

const auth = (id: string) => ({ id, email: `${id}@example.test` });

function build() {
  const repository = new InMemoryAccountDeletionRepository();
  const users = { findById: async (id: string) => ({ email: `${id}@example.test` }) };
  return { repository, service: new AccountDeletionService(users as never, repository) };
}

describe('asking for an account to be deleted', () => {
  beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-25T10:00:00Z') }));
  afterEach(() => jest.useRealTimers());

  it('keeps the request with the promised dates', async () => {
    const { repository, service } = build();
    expect(await service.mine(auth('a'))).toBeNull();
    const asked = await service.ask(auth('a'), '  Taking a break  ');
    expect(asked).toEqual({
      status: 'requested',
      requestedAt: '2026-12-25T10:00:00.000Z',
      deactivateBy: '2026-12-26T10:00:00.000Z',
      deleteBy: '2027-01-01T10:00:00.000Z',
    });
    expect(await service.mine(auth('a'))).toEqual(asked);
    expect(await repository.find('a')).toMatchObject({
      email: 'a@example.test',
      reason: 'Taking a break',
    });
  });

  it('does not move the dates when asked again, and is only about the one who asks', async () => {
    const { service } = build();
    const first = await service.ask(auth('a'));
    jest.advanceTimersByTime(3 * 24 * 60 * 60 * 1000);
    expect(await service.ask(auth('a'), 'again')).toEqual(first);
    expect(await service.mine(auth('b'))).toBeNull();
  });

  it('takes a reason of at most 500 characters, or none', () => {
    const errors = (value: object) => validateSync(plainToInstance(AskDeletionDto, value)).length;
    expect(errors({})).toBe(0);
    expect(errors({ reason: 'x'.repeat(500) })).toBe(0);
    expect(errors({ reason: 'x'.repeat(501) })).toBe(1);
    expect(errors({ reason: 5 })).toBe(1);
  });
});
