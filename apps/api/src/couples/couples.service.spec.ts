import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHmac } from 'node:crypto';

import { AuthenticatedRequestUser } from '../auth/auth.types';
import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { InMemoryCouplesRepository } from './couples.repository';
import { CouplesService } from './couples.service';

describe('CouplesService', () => {
  const buildService = () => {
    process.env.PAIRING_CODE_SECRET = 'phase4-test-pairing-secret';
    const usersRepository = new InMemoryUsersRepository();
    const couplesRepository = new InMemoryCouplesRepository();
    const usersService = new UsersService(usersRepository);
    return {
      usersRepository,
      couplesRepository,
      usersService,
      service: new CouplesService(usersService, couplesRepository),
    };
  };

  const createUser = async (
    usersService: UsersService,
    email: string,
    displayName: string,
    city: string,
  ) =>
    usersService.create({
      email,
      passwordHash: 'synthetic-password-hash',
      displayName,
      city,
    });

  const authUser = (id: string): AuthenticatedRequestUser => ({ id, email: `${id}@example.test` });

  it('creates a pending code, connects Rahul and Priya, and exposes only public partner data', async () => {
    const { service, usersService } = buildService();
    const rahul = await createUser(usersService, 'rahul@example.test', 'Rahul', 'Delhi');
    const priya = await createUser(usersService, 'priya@example.test', 'Priya', 'Mumbai');

    const generated = await service.generatePairingCode(authUser(rahul.id));
    expect(generated).toMatchObject({
      status: 'pending',
      pairingCode: expect.stringMatching(/^\d{6}$/),
    });

    const connected = await service.connect(authUser(priya.id), generated.pairingCode);
    expect(connected).toMatchObject({ status: 'connected', memberCount: 2 });
    expect(connected.partner).toMatchObject({ displayName: 'Rahul', city: 'Delhi' });
    expect(connected).not.toHaveProperty('pairingCodeHash');
    expect((await usersService.findById(rahul.id)).coupleId).toBe(
      (await usersService.findById(priya.id)).coupleId,
    );
  });

  it('returns only dashboard-safe partner fields from the active couple', async () => {
    const { service, usersService } = buildService();
    const rahul = await createUser(usersService, 'rahul@example.test', 'Rahul', 'Delhi');
    const priya = await createUser(usersService, 'priya@example.test', 'Priya', 'Mumbai');
    await usersService.updateById(rahul.id, {
      dateOfBirth: '1995-04-02',
      relationshipStartDate: '2020-01-05',
    });
    const generated = await service.generatePairingCode(authUser(rahul.id));
    await service.connect(authUser(priya.id), generated.pairingCode);

    const couple = await service.getMyCouple(authUser(priya.id));

    expect(couple?.partner).toEqual({
      id: rahul.id,
      displayName: 'Rahul',
      city: 'Delhi',
      relationshipStartDate: '2020-01-05',
    });
    expect(couple?.partner).not.toHaveProperty('email');
    expect(couple?.partner).not.toHaveProperty('dateOfBirth');
  });

  it('shares the room each partner chose, and nothing when none is chosen', async () => {
    const { service, usersService } = buildService();
    const rahul = await createUser(usersService, 'rahul@example.test', 'Rahul', 'Delhi');
    const priya = await createUser(usersService, 'priya@example.test', 'Priya', 'Mumbai');
    await usersService.updateById(rahul.id, { livingRoomId: 'indigo' });
    const generated = await service.generatePairingCode(authUser(rahul.id));
    await service.connect(authUser(priya.id), generated.pairingCode);

    expect((await service.getMyCouple(authUser(priya.id)))?.partner).toHaveProperty(
      'livingRoomId',
      'indigo',
    );
    expect((await service.getMyCouple(authUser(rahul.id)))?.partner).not.toHaveProperty(
      'livingRoomId',
    );

    await usersService.updateById(rahul.id, { livingRoomId: 'twilight_loft' });
    expect((await service.getMyCouple(authUser(priya.id)))?.partner).toHaveProperty(
      'livingRoomId',
      'twilight_loft',
    );
  });

  it('exposes partner mood only when the owner opted in to sharing', async () => {
    const { service, usersService } = buildService();
    const rahul = await createUser(usersService, 'rahul@example.test', 'Rahul', 'Delhi');
    const priya = await createUser(usersService, 'priya@example.test', 'Priya', 'Mumbai');
    await usersService.updateById(rahul.id, { mood: 'calm', shareMood: false });
    const generated = await service.generatePairingCode(authUser(rahul.id));
    await service.connect(authUser(priya.id), generated.pairingCode);

    expect((await service.getMyCouple(authUser(priya.id)))?.partner).not.toHaveProperty(
      'sharedMood',
    );
    await usersService.updateById(rahul.id, { shareMood: true });
    expect((await service.getMyCouple(authUser(priya.id)))?.partner).toHaveProperty(
      'sharedMood',
      'calm',
    );
  });

  it('rejects invalid, expired, reused and self-pairing codes', async () => {
    const { service, usersService, couplesRepository } = buildService();
    const rahul = await createUser(usersService, 'rahul@example.test', 'Rahul', 'Delhi');
    const priya = await createUser(usersService, 'priya@example.test', 'Priya', 'Mumbai');
    const thirdUser = await createUser(usersService, 'anika@example.test', 'Anika', 'Pune');

    await expect(service.connect(authUser(priya.id), '123456')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await couplesRepository.createPending({
      ownerUserId: rahul.id,
      pairingCodeHash: createHmac('sha256', process.env.PAIRING_CODE_SECRET ?? '')
        .update('654321')
        .digest('hex'),
      pairingCodeExpiresAt: new Date(Date.now() - 1),
    });
    await expect(service.connect(authUser(priya.id), '654321')).rejects.toThrow('expired');

    const generated = await service.generatePairingCode(authUser(rahul.id));
    await expect(service.connect(authUser(rahul.id), generated.pairingCode)).rejects.toThrow(
      'cannot pair an account with itself',
    );
    await service.connect(authUser(priya.id), generated.pairingCode);
    await expect(service.connect(authUser(thirdUser.id), generated.pairingCode)).rejects.toThrow(
      'already been used',
    );
    await expect(service.connect(authUser(priya.id), generated.pairingCode)).rejects.toThrow(
      'already paired',
    );
  });

  it('allows a user with an unconnected pending code to connect with a partner code', async () => {
    const { service, usersService, couplesRepository } = buildService();
    const rahul = await createUser(usersService, 'rahul@example.test', 'Rahul', 'Delhi');
    const priya = await createUser(usersService, 'priya@example.test', 'Priya', 'Mumbai');

    await service.generatePairingCode(authUser(rahul.id));
    const rahulPending = await couplesRepository.findActiveByUserId(rahul.id);
    const priyaCode = await service.generatePairingCode(authUser(priya.id));

    const connected = await service.connect(authUser(rahul.id), priyaCode.pairingCode);
    expect(connected.status).toBe('connected');
    expect(connected.partner?.displayName).toBe('Priya');
    expect((await couplesRepository.findById(rahulPending!.id))?.status).toBe('unpaired');
    expect((await usersService.findById(rahul.id)).coupleId).toBe(connected.id);
    expect((await usersService.findById(priya.id)).coupleId).toBe(connected.id);
  });

  it('unpairs both members and permits a fresh pairing-code recovery path', async () => {
    const { service, usersService } = buildService();
    const rahul = await createUser(usersService, 'rahul@example.test', 'Rahul', 'Delhi');
    const priya = await createUser(usersService, 'priya@example.test', 'Priya', 'Mumbai');
    const initial = await service.generatePairingCode(authUser(rahul.id));
    await service.connect(authUser(priya.id), initial.pairingCode);

    await expect(service.unpair(authUser(rahul.id))).resolves.toEqual({ status: 'unpaired' });
    await expect(service.getMyCouple(authUser(rahul.id))).resolves.toBeNull();
    await expect(service.getMyCouple(authUser(priya.id))).resolves.toBeNull();
    expect((await usersService.findById(rahul.id)).coupleId).toBeUndefined();
    expect((await usersService.findById(priya.id)).coupleId).toBeUndefined();

    const recovered = await service.generatePairingCode(authUser(rahul.id));
    await expect(service.connect(authUser(priya.id), recovered.pairingCode)).resolves.toMatchObject(
      {
        status: 'connected',
      },
    );
  });

  it('does not report a connection when an atomic consume loses a race', async () => {
    const { service, usersService, couplesRepository } = buildService();
    const rahul = await createUser(usersService, 'rahul@example.test', 'Rahul', 'Delhi');
    const priya = await createUser(usersService, 'priya@example.test', 'Priya', 'Mumbai');
    const generated = await service.generatePairingCode(authUser(rahul.id));
    jest.spyOn(couplesRepository, 'consumePairingCode').mockResolvedValue(undefined);

    await expect(service.connect(authUser(priya.id), generated.pairingCode)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect((await usersService.findById(priya.id)).coupleId).toBeUndefined();
  });

  it('includes partner online presence when the socket gateway is wired', async () => {
    process.env.PAIRING_CODE_SECRET = 'phase4-test-pairing-secret';
    const usersRepository = new InMemoryUsersRepository();
    const couplesRepository = new InMemoryCouplesRepository();
    const usersService = new UsersService(usersRepository);
    const mockGateway = {
      isUserOnline: jest.fn((userId: string): boolean => userId.endsWith('online')),
    };
    const service = new CouplesService(
      usersService,
      couplesRepository,
      undefined,
      mockGateway as never,
    );
    const rahul = await createUser(usersService, 'rahul-on@example.test', 'Rahul', 'Delhi');
    const priya = await createUser(usersService, 'priya-on@example.test', 'Priya', 'Mumbai');
    const generated = await service.generatePairingCode(authUser(rahul.id));
    await service.connect(authUser(priya.id), generated.pairingCode);

    mockGateway.isUserOnline.mockReturnValueOnce(true).mockReturnValueOnce(false);
    expect((await service.getMyCouple(authUser(priya.id)))?.partner?.online).toBe(true);
    expect((await service.getMyCouple(authUser(priya.id)))?.partner?.online).toBe(false);
  });
});
