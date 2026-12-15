import { ForbiddenException, NotFoundException } from '@nestjs/common';

import { InMemoryCouplesRepository } from '../couples/couples.repository';
import { CouplesService } from '../couples/couples.service';
import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import {
  InMemoryTalkSessionsRepository,
  MongoTalkSessionsRepository,
  RECENT_ACTIONS,
} from './talk-sessions.repository';
import { TalkPresenceService } from './talk-presence.service';
import { TalkService } from './talk.service';

const auth = (id: string) => ({ id, email: `${id}@example.test` });

async function build(online = true) {
  const users = new UsersService(new InMemoryUsersRepository());
  const couples = new CouplesService(users, new InMemoryCouplesRepository());
  const sessions = new InMemoryTalkSessionsRepository();
  const presence = new TalkPresenceService(couples, users);
  presence.attach({
    in: () => ({ fetchSockets: async () => (online ? [{ data: {} }] : []) }),
  } as never);
  const talk = new TalkService(couples, users, sessions, presence);
  const create = (name: string) =>
    users.create({
      email: `${name}@example.test`,
      passwordHash: 'synthetic-password-hash',
      displayName: name,
      city: 'Delhi',
    });
  const pair = async (a: { id: string }, b: { id: string }) =>
    couples.connect(auth(b.id), (await couples.generatePairingCode(auth(a.id))).pairingCode);
  return { users, couples, sessions, talk, create, pair };
}

describe('TalkService', () => {
  it('gives both partners the same session, each from their own side', async () => {
    const { users, talk, create, pair } = await build();
    const aman = await create('Aman');
    const priya = await create('Priya');
    await pair(aman, priya);
    await users.updateById(aman.id, { livingRoomId: 'indigo', avatarLook: 'rahul-varsity' });

    const his = await talk.getSession(auth(aman.id));
    const hers = await talk.getSession(auth(priya.id));
    expect(hers.coupleId).toBe(his.coupleId);
    expect(hers.version).toBe(his.version);
    expect(hers.partner).toEqual({
      id: aman.id,
      displayName: 'Aman',
      avatarLook: 'rahul-varsity',
      livingRoomId: 'indigo',
      presence: { state: 'online' },
    });
    expect(hers.me).toEqual({ id: priya.id, displayName: 'Priya' });
    expect(his.me.id).toBe(aman.id);
    expect(his.partner.id).toBe(priya.id);
  });

  it('shares nothing about a partner beyond what Talk draws', async () => {
    const { users, talk, create, pair } = await build();
    const aman = await create('Aman');
    const priya = await create('Priya');
    await pair(aman, priya);
    await users.updateById(aman.id, {
      dateOfBirth: '1995-04-02',
      mood: 'sad',
      shareMood: true,
      profilePhotoId: 'photo-1',
    });
    const text = JSON.stringify(await talk.getSession(auth(priya.id)));
    for (const secret of ['example.test', 'Delhi', '1995-04-02', 'sad', 'photo-1', 'password'])
      expect(text).not.toContain(secret);
  });

  it('sends the server clock', async () => {
    const { talk, create, pair } = await build();
    const aman = await create('Aman');
    await pair(aman, await create('Priya'));
    const before = Date.now();
    const at = Date.parse((await talk.getSession(auth(aman.id))).serverNow);
    expect(at).toBeGreaterThanOrEqual(before);
    expect(at).toBeLessThanOrEqual(Date.now());
  });

  it('opens while the partner is offline', async () => {
    const { talk, create, pair } = await build(false);
    const aman = await create('Aman');
    await pair(aman, await create('Priya'));
    expect((await talk.getSession(auth(aman.id))).partner.presence).toEqual({ state: 'offline' });
  });

  it('stays closed without a connected partner, and creates nothing', async () => {
    const { couples, sessions, talk, create } = await build();
    const ensure = jest.spyOn(sessions, 'ensure');
    const aman = await create('Aman');
    await expect(talk.getSession(auth(aman.id))).rejects.toBeInstanceOf(ForbiddenException);
    await couples.generatePairingCode(auth(aman.id));
    await expect(talk.getSession(auth(aman.id))).rejects.toBeInstanceOf(ForbiddenException);
    expect(ensure).not.toHaveBeenCalled();
  });

  it('closes for both after unpairing, and starts fresh with someone new', async () => {
    const { couples, talk, create, pair } = await build();
    const aman = await create('Aman');
    const priya = await create('Priya');
    const old = await pair(aman, priya);
    await talk.getSession(auth(aman.id));
    await couples.unpair(auth(priya.id));
    for (const id of [aman.id, priya.id])
      await expect(talk.getSession(auth(id))).rejects.toBeInstanceOf(ForbiddenException);

    await pair(aman, await create('Anika'));
    const next = await talk.getSession(auth(aman.id));
    expect(next.coupleId).not.toBe(old.id);
    expect(next.partner.displayName).toBe('Anika');
  });

  it('never opens another couple session', async () => {
    const { talk, create, pair } = await build();
    const aman = await create('Aman');
    const priya = await create('Priya');
    const ravi = await create('Ravi');
    const meera = await create('Meera');
    await pair(aman, priya);
    await pair(ravi, meera);
    const theirs = await talk.getSession(auth(ravi.id));
    expect(theirs.coupleId).not.toBe((await talk.getSession(auth(aman.id))).coupleId);
    expect([theirs.me.id, theirs.partner.id]).toEqual([ravi.id, meera.id]);
    await expect(talk.getSession(auth('nobody'))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('reports a deleted account instead of a half-empty session', async () => {
    const { users, talk, create, pair } = await build();
    const aman = await create('Aman');
    await pair(aman, await create('Priya'));
    jest.spyOn(users, 'findById').mockRejectedValue(new NotFoundException('User not found'));
    await expect(talk.getSession(auth(aman.id))).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('MongoTalkSessionsRepository', () => {
  const chain = (exec: () => Promise<unknown>) => ({ lean: () => ({ exec }) });

  it("finds the other phone's session when both create it at once", async () => {
    const findOneAndUpdate = jest
      .fn()
      .mockReturnValueOnce(
        chain(() => Promise.reject(Object.assign(new Error('dup'), { code: 11000 }))),
      )
      .mockReturnValueOnce(chain(async () => ({ coupleId: 'c1', version: 7 })));
    const repository = new MongoTalkSessionsRepository({ findOneAndUpdate } as never);
    await expect(repository.ensure('c1')).resolves.toEqual({
      coupleId: 'c1',
      version: 7,
      feelings: {},
      flowers: {},
      pickedUp: {},
      postures: {},
      moments: {},
      knockAgainAt: {},
      awaySince: {},
    });
  });

  const change = {
    coupleId: 'c1',
    userId: '65f0c0ffee',
    clientActionId: 'action-000000001',
    feeling: null,
  };

  it('changes one field of one person, once per action', async () => {
    const findOneAndUpdate = jest.fn(() =>
      chain(async () => ({ coupleId: 'c1', version: 8, feelings: {} })),
    );
    const repository = new MongoTalkSessionsRepository({ findOneAndUpdate } as never);
    await repository.setFeeling(change);
    const [filter, update] = findOneAndUpdate.mock.calls[0] as unknown as [unknown, unknown];
    expect(filter).toEqual({ coupleId: 'c1', recentActions: { $ne: 'action-000000001' } });
    expect(update).toMatchObject({
      $unset: { 'feelings.65f0c0ffee': 1 },
      $inc: { version: 1 },
      $push: { recentActions: { $each: ['action-000000001'], $slice: -RECENT_ACTIONS } },
    });
  });

  it.each(['a.b', '$where', '', 'a b'])('never builds a field name from %p', async (userId) => {
    const repository = new MongoTalkSessionsRepository({} as never);
    const flower = { id: 'flower-000000001', sentAt: new Date(0) };
    await expect(
      repository.sendFlower({ coupleId: 'c1', recipientId: userId, flower }),
    ).rejects.toThrow('Unexpected');
    await expect(
      repository.pickUpFlower({ ...change, userId, flowerId: flower.id, at: new Date(0) }),
    ).rejects.toThrow('Unexpected');
    await expect(repository.setFeeling({ ...change, userId })).rejects.toThrow('Unexpected');
  });

  it('lets one rose wait at a time, and picks up only that one', async () => {
    const findOneAndUpdate = jest.fn(() => chain(async () => ({ coupleId: 'c1', version: 8 })));
    const repository = new MongoTalkSessionsRepository({ findOneAndUpdate } as never);
    const flower = { id: 'flower-000000001', sentAt: new Date(0) };
    await repository.sendFlower({ coupleId: 'c1', recipientId: 'priya', flower });
    await repository.pickUpFlower({
      ...change,
      userId: 'priya',
      flowerId: flower.id,
      at: new Date(0),
    });
    const calls = findOneAndUpdate.mock.calls as unknown as [object, object][];
    expect(calls[0]?.[0]).toEqual({
      coupleId: 'c1',
      recentActions: { $ne: flower.id },
      'flowers.priya': { $exists: false },
      'pickedUp.priya.id': { $ne: flower.id },
    });
    expect(calls[0]?.[1]).toMatchObject({
      $set: { 'flowers.priya': flower },
      $inc: { version: 1 },
    });
    expect(calls[1]?.[0]).toEqual({
      coupleId: 'c1',
      recentActions: { $ne: change.clientActionId },
      'flowers.priya.id': flower.id,
    });
    expect(calls[1]?.[1]).toMatchObject({
      $unset: { 'flowers.priya': 1 },
      $set: { 'pickedUp.priya': { id: flower.id, at: new Date(0) } },
      $inc: { version: 1 },
    });
  });

  it('does not hide a real database failure', async () => {
    const findOneAndUpdate = jest.fn(() => chain(() => Promise.reject(new Error('db down'))));
    const repository = new MongoTalkSessionsRepository({ findOneAndUpdate } as never);
    await expect(repository.ensure('c1')).rejects.toThrow('db down');
    expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
  });
});
