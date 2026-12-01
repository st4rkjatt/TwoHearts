import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { InMemoryUsersRepository, MongoUsersRepository } from './users.repository';
import { livingRoomIds } from './rooms';
import { UpdateProfileDto } from './users.dto';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

const errorsFor = async (input: Record<string, unknown>) =>
  (await validate(plainToInstance(UpdateProfileDto, input), { whitelist: true })).map(
    (error) => error.property,
  );

describe('living room choice', () => {
  const build = async () => {
    const usersService = new UsersService(new InMemoryUsersRepository());
    const user = await usersService.create({
      email: 'aman@example.test',
      passwordHash: 'synthetic-password-hash',
      displayName: 'Aman',
      city: 'Delhi',
      avatarLook: 'rahul-varsity',
    });
    return {
      controller: new UsersController(usersService),
      currentUser: { id: user.id, email: user.email },
    };
  };

  it.each([...livingRoomIds])('accepts %s', async (livingRoomId) => {
    expect(await errorsFor({ livingRoomId })).toEqual([]);
  });

  it.each([
    ['an unknown room', 'castle'],
    ['null', null],
    ['an empty value', ''],
    ['a list', ['rose']],
  ])('rejects %s', async (_label, livingRoomId) => {
    expect(await errorsFor({ livingRoomId })).toEqual(['livingRoomId']);
  });

  it('saves the room and leaves the rest of the profile alone', async () => {
    const { controller, currentUser } = await build();
    const before = await controller.getMe(currentUser);
    expect(before.data.user).not.toHaveProperty('livingRoomId');

    const input = plainToInstance(UpdateProfileDto, { livingRoomId: 'rose' });
    await controller.updateMe(currentUser, input);

    expect((await controller.getMe(currentUser)).data.user).toMatchObject({
      livingRoomId: 'rose',
      displayName: 'Aman',
      city: 'Delhi',
      avatarLook: 'rahul-varsity',
    });
  });

  it('keeps the room when another field is edited', async () => {
    const { controller, currentUser } = await build();
    await controller.updateMe(
      currentUser,
      plainToInstance(UpdateProfileDto, { livingRoomId: 'indigo' }),
    );
    await controller.updateMe(currentUser, plainToInstance(UpdateProfileDto, { city: 'Pune' }));
    expect((await controller.getMe(currentUser)).data.user).toMatchObject({
      livingRoomId: 'indigo',
      city: 'Pune',
    });
  });

  it('reads the room back from a database record', async () => {
    const record = { _id: 'u1', email: 'a@example.test', livingRoomId: 'twilight_loft' };
    const chain = { select: () => chain, lean: () => chain, exec: async () => record };
    const repository = new MongoUsersRepository({ findById: () => chain } as never);
    expect((await repository.findById('u1'))?.livingRoomId).toBe('twilight_loft');
  });

  it.each([
    [true, []],
    [false, []],
    ['yes', ['shareLastSeen']],
    [null, ['shareLastSeen']],
  ])('validates shareLastSeen %s', async (shareLastSeen, expected) => {
    expect(await errorsFor({ shareLastSeen })).toEqual(expected);
  });

  it('shares last seen until the user turns it off', async () => {
    const { controller, currentUser } = await build();
    expect((await controller.getMe(currentUser)).data.user.shareLastSeen).toBe(true);
    await controller.updateMe(
      currentUser,
      plainToInstance(UpdateProfileDto, { shareLastSeen: false }),
    );
    expect((await controller.getMe(currentUser)).data.user.shareLastSeen).toBe(false);
  });
});
