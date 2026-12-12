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
    await update({ characterId: 'boy' });
    expect(await me()).toMatchObject({
      characterId: 'boy',
      outfitId: 'default',
      avatarLook: 'rahul-varsity',
    });
  });

  it('gives a new profile a stand-in look from its group for what still draws looks', async () => {
    const { update, me } = await build({ sex: 'Female' });
    await update({ characterId: 'rain' });
    expect(await me()).toMatchObject({
      characterId: 'rain',
      outfitId: 'default',
      avatarLook: 'priya-hoodie',
    });
  });

  it('keeps the wardrobe look in step for Rahul and Priya', async () => {
    const { update, me } = await build({ sex: 'Male' });
    await update({ characterId: 'rahul', outfitId: 'camp' });
    expect(await me()).toMatchObject({
      characterId: 'rahul',
      outfitId: 'camp',
      avatarLook: 'rahul-camp',
    });

    await update({ outfitId: 'hoodie' });
    expect(await me()).toMatchObject({
      characterId: 'rahul',
      outfitId: 'hoodie',
      avatarLook: 'rahul-hoodie',
    });
  });

  it('shows the look an older app picks on the stage too', async () => {
    const { update, me } = await build({ sex: 'Female' });
    await update({ avatarLook: 'priya-camp' });
    expect(await me()).toMatchObject({
      characterId: 'priya',
      outfitId: 'camp',
      avatarLook: 'priya-camp',
    });
  });

  it.each([
    ['an outfit the character lacks', { characterId: 'boy', outfitId: 'hoodie' }],
    ['a character from the other group', { characterId: 'rain' }],
    ['an outfit before any character', { outfitId: 'hoodie' }],
  ])('refuses %s and changes nothing', async (_label, input) => {
    const { update, me } = await build({ sex: 'Male' });
    await expect(update(input)).rejects.toThrow();
    expect(await me()).not.toHaveProperty('characterId');
  });

  it('uses the look as the group when the profile has no sex', async () => {
    const { update } = await build({ avatarLook: 'rahul-varsity' });
    await expect(update({ characterId: 'rain' })).rejects.toThrow();
    await expect(update({ characterId: 'snow' })).resolves.toMatchObject({ success: true });
  });

  it('asks again after the group changes', async () => {
    const { update, me } = await build({ sex: 'Male' });
    await update({ characterId: 'snow' });
    await update({ sex: 'Female' });
    const user = await me();
    expect(user).toMatchObject({ sex: 'Female' });
    expect(user).not.toHaveProperty('characterId');
    expect(user).not.toHaveProperty('outfitId');

    await update({ characterId: 'rain' });
    expect(await me()).toMatchObject({ characterId: 'rain', outfitId: 'default' });
  });

  it('can change group and character in one go', async () => {
    const { update, me } = await build({ sex: 'Male', avatarLook: 'rahul-varsity' });
    await update({ sex: 'Female', characterId: 'priya', outfitId: 'varsity' });
    expect(await me()).toMatchObject({
      characterId: 'priya',
      outfitId: 'varsity',
      avatarLook: 'priya-varsity',
    });
  });

  it('reads the character back from a database record', async () => {
    const record = { _id: 'u1', email: 'a@example.test', characterId: 'snow', outfitId: 'default' };
    const chain = { select: () => chain, lean: () => chain, exec: async () => record };
    const repository = new MongoUsersRepository({ findById: () => chain } as never);
    expect(await repository.findById('u1')).toMatchObject({
      characterId: 'snow',
      outfitId: 'default',
    });
  });
});
