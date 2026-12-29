import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { AskDeletionDto } from './account-deletion.controller';
import { InMemoryAccountDeletionRepository } from './account-deletion.repository';
import { AccountDeletionService } from './account-deletion.service';

const auth = (id: string) => ({ id, email: `${id}@example.test` });

function build() {
  const repository = new InMemoryAccountDeletionRepository();
  const users = {
    findById: async (id: string) => ({ id, email: `${id}@example.test` }),
    findByEmail: async (email: string) =>
      email === 'b@example.test' ? { id: 'b', email } : undefined,
    updateById: jest.fn(async () => undefined),
  };
  const gateway = { disconnectUser: jest.fn() };
  const eraser = {
    forgetPhones: jest.fn(async () => undefined),
    erase: jest.fn(async () => undefined),
  };
  const service = new AccountDeletionService(
    users as never,
    repository,
    gateway as never,
    eraser as never,
  );
  return { repository, users, gateway, eraser, service };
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

  it('switches off first and deletes 15 minutes later at the earliest', async () => {
    const { service, users, gateway, eraser, repository } = build();
    await expect(service.switchOff('a')).rejects.toThrow('did not ask');
    await expect(service.erase('a')).rejects.toThrow('did not ask');
    await service.ask(auth('a'), 'Bye');
    await expect(service.erase('a')).rejects.toThrow('Switch the account off first');

    expect(await service.switchOff('a')).toMatchObject({
      status: 'deactivated',
      email: 'a@example.test',
      canDeleteFrom: '2026-12-25T10:15:00.000Z',
    });
    expect(users.updateById).toHaveBeenCalledWith(
      'a',
      expect.objectContaining({ switchedOffAt: expect.any(Date), refreshTokenHash: undefined }),
    );
    expect(eraser.forgetPhones).toHaveBeenCalledWith('a');
    expect(gateway.disconnectUser).toHaveBeenCalledWith('a');

    await expect(service.erase('a')).rejects.toThrow('Wait 15 minutes');
    expect(eraser.erase).not.toHaveBeenCalled();
    jest.advanceTimersByTime(15 * 60 * 1000);
    // Half way it fails: the request stays open, so that it can be done again.
    eraser.erase.mockRejectedValueOnce(new Error('database away'));
    await expect(service.erase('a')).rejects.toThrow('database away');
    expect((await repository.find('a'))?.status).toBe('deactivated');

    expect(await service.erase('a')).toMatchObject({ status: 'deleted', userId: 'a' });
    const kept = await repository.find('a');
    expect(kept).not.toHaveProperty('email');
    expect(kept).not.toHaveProperty('reason');
    await service.erase('a');
    expect(eraser.erase).toHaveBeenCalledTimes(2);
  });

  it('takes a request that came by email, only for an account that exists', async () => {
    const { service } = build();
    expect(await service.askedByEmail('b@example.test')).toMatchObject({ userId: 'b' });
    await expect(service.askedByEmail('x@example.test')).rejects.toThrow('No account');
    const { items, total } = await service.list({ show: 'waiting', total: true });
    expect({ total, ids: items.map(({ userId }) => userId) }).toEqual({ total: 1, ids: ['b'] });
  });

  it('counts what waits with the nearest deadline, and finds by email, reason or id', async () => {
    const { service } = build();
    for (const id of ['a', 'b', 'c']) {
      await service.ask(auth(id), id === 'c' ? 'Too SAD' : undefined);
      jest.advanceTimersByTime(60 * 60 * 1000);
    }
    await service.switchOff('a');
    expect(await service.waiting()).toEqual({
      toSwitchOff: { count: 2, nextDeadline: '2026-12-26T11:00:00.000Z' },
      toDelete: { count: 1, nextDeadline: '2027-01-01T10:00:00.000Z' },
    });
    const ids = async (show: 'waiting' | 'requested' | 'deactivated' | 'deleted', text?: string) =>
      (await service.list({ show, ...(text ? { text } : {}) })).items.map(({ userId }) => userId);
    expect(await ids('waiting')).toEqual(['a', 'b', 'c']);
    expect(await ids('requested')).toEqual(['b', 'c']);
    expect(await ids('deactivated')).toEqual(['a']);
    expect(await ids('deleted')).toEqual([]);
    expect(await ids('waiting', 'B@EXAMPLE')).toEqual(['b']);
    expect(await ids('waiting', 'sad')).toEqual(['c']);
  });
});
