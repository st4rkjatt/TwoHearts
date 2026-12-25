import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { STAGE_OUTFITS } from '../stage/stage-catalog.generated';
import { stageCharacterIds } from './stage-character';
import { UpdateProfileDto } from './users.dto';
import { UsersController } from './users.controller';
import { InMemoryUsersRepository, MongoUsersRepository } from './users.repository';
import { UsersService } from './users.service';

const errorsFor = async (input: Record<string, unknown>) =>
  (await validate(plainToInstance(UpdateProfileDto, input), { whitelist: true })).map(
    (error) => error.property,
  );

describe('stage character choice', () => {
  const build = async (profile: { sex?: 'Male' | 'Female'; avatarLook?: 'rahul-varsity' } = {}) => {
    const usersService = new UsersService(new InMemoryUsersRepository());
    const user = await usersService.create({
      email: 'aman@example.test',
      passwordHash: 'synthetic-password-hash',
      displayName: 'Aman',
      city: 'Delhi',
      ...profile,
    });
    const controller = new UsersController(usersService);
    const currentUser = { id: user.id, email: user.email };
    return {
      update: (input: Record<string, unknown>) =>
        controller.updateMe(currentUser, plainToInstance(UpdateProfileDto, input)),
      me: async () => (await controller.getMe(currentUser)).data.user,
    };
  };

  it.each([...stageCharacterIds])('accepts %s', async (characterId) => {
    expect(await errorsFor({ characterId, outfitId: STAGE_OUTFITS[characterId][0] })).toEqual([]);
  });

  it.each([
    ['an unknown character', { characterId: 'mario' }, ['characterId']],
    ['a null character', { characterId: null }, ['characterId']],
    ['an empty outfit', { outfitId: '' }, ['outfitId']],
    ['a long outfit', { outfitId: 'x'.repeat(41) }, ['outfitId']],
    ['a numeric outfit', { outfitId: 3 }, ['outfitId']],
  ])('rejects %s', async (_label, input, expected) => {
    expect(await errorsFor(input)).toEqual(expected);
  });

  it('saves a new character in its first outfit and keeps the older look for older apps', async () => {
    const { update, me } = await build({ sex: 'Male', avatarLook: 'rahul-varsity' });
    await update({ characterId: 'twoh_boy' });
    expect(await me()).toMatchObject({
      characterId: 'twoh_boy',
      outfitId: 'default',
      avatarLook: 'rahul-varsity',
    });
  });

  it('gives a new profile a stand-in look from its group for what still draws looks', async () => {
    const { update, me } = await build({ sex: 'Female' });
    await update({ characterId: 'camila' });
    expect(await me()).toMatchObject({
      characterId: 'camila',
      outfitId: 'default',
      avatarLook: 'priya-hoodie',
    });
  });

  it('rejects removed legacy characters', async () => {
    expect(await errorsFor({ characterId: 'rahul' })).toEqual(['characterId']);
    expect(await errorsFor({ characterId: 'priya' })).toEqual(['characterId']);
    expect(await errorsFor({ characterId: 'snow' })).toEqual(['characterId']);
    expect(await errorsFor({ characterId: 'rain' })).toEqual(['characterId']);
  });

  it.each([
    ['an outfit the character lacks', { characterId: 'twoh_boy', outfitId: 'hoodie' }],
    ['a character from the other group', { characterId: 'camila' }],
    ['an outfit before any character', { outfitId: 'hoodie' }],
  ])('refuses %s and changes nothing', async (_label, input) => {
    const { update, me } = await build({ sex: 'Male' });
    await expect(update(input)).rejects.toThrow();
    expect(await me()).not.toHaveProperty('characterId');
  });

  it('uses the look as the group when the profile has no sex', async () => {
    const { update } = await build({ avatarLook: 'rahul-varsity' });
    await expect(update({ characterId: 'camila' })).rejects.toThrow();
    await expect(update({ characterId: 'savi' })).resolves.toMatchObject({ success: true });
  });

  it('asks again after the group changes', async () => {
    const { update, me } = await build({ sex: 'Male' });
    await update({ characterId: 'savi' });
    await update({ sex: 'Female' });
    const user = await me();
    expect(user).toMatchObject({ sex: 'Female' });
    expect(user).not.toHaveProperty('characterId');
    expect(user).not.toHaveProperty('outfitId');

    await update({ characterId: 'hikari' });
    expect(await me()).toMatchObject({ characterId: 'hikari', outfitId: 'default' });
  });

  it('can change group and character in one go', async () => {
    const { update, me } = await build({ sex: 'Male', avatarLook: 'rahul-varsity' });
    await update({ sex: 'Female', characterId: 'long_hair', outfitId: 'default' });
    expect(await me()).toMatchObject({
      characterId: 'long_hair',
      outfitId: 'default',
      avatarLook: 'priya-hoodie',
    });
  });

  it('reads the character back from a database record', async () => {
    const record = { _id: 'u1', email: 'a@example.test', characterId: 'savi', outfitId: 'default' };
    const chain = { select: () => chain, lean: () => chain, exec: async () => record };
    const repository = new MongoUsersRepository({ findById: () => chain } as never);
    expect(await repository.findById('u1')).toMatchObject({
      characterId: 'savi',
      outfitId: 'default',
    });
  });

  it('broadcasts partner:profile to the connected partner when character or room changes', async () => {
    const usersService = new UsersService(new InMemoryUsersRepository());
    const user = await usersService.create({
      email: 'aria@example.test',
      passwordHash: 'synthetic-password-hash',
      displayName: 'Aria',
      city: 'Delhi',
      sex: 'Female',
    });
    const broadcastPartnerProfile = jest.fn();
    const couplesService = {
      getMyCouple: jest.fn(async () => ({
        id: 'couple-1',
        status: 'connected',
        partner: { id: 'partner-1' },
      })),
    };
    const gateway = { broadcastPartnerProfile };
    const controller = new UsersController(
      usersService,
      couplesService as never,
      gateway as never,
    );
    await controller.updateMe(
      { id: user.id, email: user.email },
      plainToInstance(UpdateProfileDto, { characterId: 'mila', outfitId: 'default', livingRoomId: 'twilight_loft' }),
    );
    expect(broadcastPartnerProfile).toHaveBeenCalledWith(
      'partner-1',
      expect.objectContaining({
        userId: user.id,
        characterId: 'mila',
        outfitId: 'default',
        livingRoomId: 'twilight_loft',
      }),
    );
  });
});
