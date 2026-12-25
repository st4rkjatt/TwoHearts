import { JwtService } from '@nestjs/jwt';

import { ResetPasswordDto, SignupDto } from '../users/users.dto';
import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { AuthService } from './auth.service';
import { AuthRateLimiter } from './auth-rate-limiter';
import type { FirebaseGoogleIdentity } from './firebase-google-identity';

describe('AuthService', () => {
  const buildService = () => {
    const repository = new InMemoryUsersRepository();
    const usersService = new UsersService(repository);
    const jwtService = new JwtService({ secret: 'test-only-secret' });
    const deliveredTokens: string[] = [];
    const notifier = {
      deliver: async (_email: string, token: string) => void deliveredTokens.push(token),
    };
    const googleIdentity = {
      verify: jest.fn(async (_token: string): ReturnType<FirebaseGoogleIdentity['verify']> => ({
        uid: 'firebase-google-uid',
        email: 'rahul@example.test',
        name: 'Rahul from Google',
        photoUrl: 'https://lh3.googleusercontent.com/test-initial-avatar',
      })),
    };
    return {
      googleIdentity,
      service: new AuthService(
        usersService,
        jwtService,
        repository,
        notifier,
        new AuthRateLimiter(),
        googleIdentity as unknown as FirebaseGoogleIdentity,
      ),
      repository,
      deliveredTokens,
    };
  };

  const rahul: SignupDto = {
    email: 'rahul@example.test',
    password: 'RahulSecure123!',
    displayName: 'Rahul',
    city: 'Delhi',
  };

  it('lets nobody in to an account that is switched off, by password, Google or an old pass', async () => {
    const { service, repository } = buildService();
    const { user, refreshToken } = await service.signup(rahul);
    await repository.linkFirebaseUid(
      user.id,
      'firebase-google-uid',
      (await repository.findById(user.id))!.passwordHash!,
    );
    await repository.updateById(user.id, { switchedOffAt: new Date() });
    for (const attempt of [
      service.login({ email: rahul.email, password: rahul.password }),
      service.googleLogin('a-google-token'),
      service.refresh(refreshToken),
    ]) {
      await expect(attempt).rejects.toThrow('This account is switched off');
    }
    // Who does not know the password learns nothing about the account.
    await expect(service.login({ email: rahul.email, password: 'wrong' })).rejects.toThrow(
      'Invalid email or password',
    );
  });

  it('signs up, logs in, and returns only public user fields', async () => {
    const { service } = buildService();
    const signup = await service.signup(rahul);
    expect(signup.user).toMatchObject({ email: rahul.email, displayName: 'Rahul', city: 'Delhi' });
    expect(signup.user).not.toHaveProperty('passwordHash');
    expect(signup.accessToken).toEqual(expect.any(String));

    const login = await service.login({ email: 'RAHUL@example.test', password: rahul.password });
    expect(login.user.id).toBe(signup.user.id);
    await expect(service.login({ email: rahul.email, password: 'wrong-password' })).rejects.toThrow(
      'Invalid email or password',
    );
  });

  it('creates a Google user before profile setup and signs the same Firebase UID back in', async () => {
    const { service, repository, googleIdentity } = buildService();
    const signup = await service.googleLogin('firebase-test-token', undefined);
    expect(signup.user).toMatchObject({
      email: rahul.email,
      displayName: 'Rahul from Google',
      city: '',
    });
    expect(signup.user).not.toHaveProperty('firebaseUid');
    expect(signup.user).not.toHaveProperty('avatarLook');
    expect((await repository.findById(signup.user.id))?.passwordHash).toBeUndefined();
    googleIdentity.verify.mockResolvedValueOnce({
      uid: 'firebase-google-uid',
      email: 'renamed@example.test',
      name: 'Renamed',
    });
    const returning = await service.googleLogin('firebase-test-token', undefined);
    expect(returning.user).toEqual(
      expect.objectContaining({ id: signup.user.id, displayName: 'Rahul from Google' }),
    );
  });

  it('copies the verified Google photo to new, returning and linked profiles', async () => {
    const { service, repository, googleIdentity } = buildService();
    const signup = await service.googleLogin('test-token');
    expect(signup.user.profilePhotoUrl).toBe(
      'https://lh3.googleusercontent.com/test-initial-avatar',
    );
    const photoUrl = 'https://lh3.googleusercontent.com/test-updated-avatar';
    googleIdentity.verify.mockResolvedValueOnce({
      uid: 'firebase-google-uid',
      email: rahul.email,
      photoUrl,
    });
    const returning = await service.googleLogin('test-token');
    expect(returning.user.profilePhotoUrl).toBe(photoUrl);
    expect((await repository.findById(signup.user.id))?.profilePhotoUrl).toBe(photoUrl);
    googleIdentity.verify.mockResolvedValueOnce({ uid: 'firebase-google-uid', email: rahul.email });
    expect((await service.googleLogin('test-token')).user.profilePhotoUrl).toBeUndefined();

    const another = buildService();
    const existing = await another.service.signup(rahul);
    const linked = await another.service.googleLogin('test-token', rahul.password);
    expect(linked.user).toMatchObject({
      id: existing.user.id,
      profilePhotoUrl: 'https://lh3.googleusercontent.com/test-initial-avatar',
    });
  });

  it('links a matching email account only after password verification', async () => {
    const { service, googleIdentity } = buildService();
    const original = await service.signup(rahul);
    await expect(service.googleLogin('firebase-test-token', undefined)).rejects.toThrow(
      'Enter your TwoHearts password to connect Google.',
    );
    await expect(service.googleLogin('firebase-test-token', 'wrong')).rejects.toThrow(
      'Incorrect TwoHearts password.',
    );
    const linked = await service.googleLogin('firebase-test-token', rahul.password);
    expect(linked.user.id).toBe(original.user.id);
    expect((await service.googleLogin('firebase-test-token', undefined)).user.id).toBe(
      original.user.id,
    );
    googleIdentity.verify.mockResolvedValueOnce({
      uid: 'different-uid',
      email: rahul.email,
      name: 'Rahul',
    });
    await expect(service.googleLogin('different-token', rahul.password)).rejects.toThrow(
      'This Google account could not be connected.',
    );
  });

  it('resolves concurrent signups for the same Firebase UID to a single TwoHearts account', async () => {
    const { service } = buildService();
    const [one, two] = await Promise.all([
      service.googleLogin('first-token', undefined),
      service.googleLogin('second-token', undefined),
    ]);
    expect(one.user.id).toBe(two.user.id);
  });

  it('rotates refresh tokens and rejects the previous token', async () => {
    const { service } = buildService();
    const initial = await service.signup(rahul);
    const rotated = await service.refresh(initial.refreshToken);
    expect(rotated.refreshToken).not.toBe(initial.refreshToken);
    await expect(service.refresh(initial.refreshToken)).rejects.toThrow('revoked');
    await expect(service.refresh(rotated.refreshToken)).resolves.toMatchObject({
      accessToken: expect.any(String),
    });
  });

  it('keeps password recovery responses generic and accepts the delivered token', async () => {
    const { service, deliveredTokens } = buildService();
    const unknownResponse = await service.requestPasswordReset('nobody@example.test');
    expect(unknownResponse.message).toContain('If an account exists');
    expect(deliveredTokens).toHaveLength(0);

    await service.signup(rahul);
    await expect(service.requestPasswordReset(rahul.email)).resolves.toEqual({
      message: 'If an account exists, recovery instructions will be sent.',
    });
    expect(deliveredTokens).toHaveLength(1);
    const recoveryToken = deliveredTokens[0];
    if (!recoveryToken) throw new Error('Expected a recovery token to be delivered');
    const resetInput: ResetPasswordDto = {
      token: recoveryToken,
      newPassword: 'RahulNewSecure123!',
    };
    await expect(service.resetPassword(resetInput)).resolves.toEqual({
      message: 'Password reset successfully.',
    });
    await expect(service.login({ email: rahul.email, password: rahul.password })).rejects.toThrow();
    await expect(
      service.login({ email: rahul.email, password: resetInput.newPassword }),
    ).resolves.toMatchObject({
      user: { email: rahul.email },
    });
  });

  it('does not allow a user profile service call to cross user IDs', async () => {
    const { repository } = buildService();
    const usersService = new UsersService(repository);
    const first = await usersService.create({
      email: 'rahul@example.test',
      passwordHash: 'synthetic-hash',
      displayName: 'Rahul',
      city: 'Delhi',
    });
    const second = await usersService.create({
      email: 'priya@example.test',
      passwordHash: 'synthetic-hash',
      displayName: 'Priya',
      city: 'Mumbai',
    });
    expect((await usersService.findById(first.id)).email).toBe('rahul@example.test');
    expect((await usersService.findById(second.id)).email).toBe('priya@example.test');
    expect(first.id).not.toBe(second.id);
  });
});
