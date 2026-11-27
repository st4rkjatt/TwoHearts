import { JwtService } from '@nestjs/jwt';

import { ResetPasswordDto, SignupDto } from '../users/users.dto';
import { InMemoryUsersRepository } from '../users/users.repository';
import { UsersService } from '../users/users.service';
import { AuthService } from './auth.service';
import { AuthRateLimiter } from './auth-rate-limiter';

describe('AuthService', () => {
  const buildService = () => {
    const repository = new InMemoryUsersRepository();
    const usersService = new UsersService(repository);
    const jwtService = new JwtService({ secret: 'test-only-secret' });
    const deliveredTokens: string[] = [];
    const notifier = {
      deliver: async (_email: string, token: string) => void deliveredTokens.push(token),
    };
    return {
      service: new AuthService(
        usersService,
        jwtService,
        repository,
        notifier,
        new AuthRateLimiter(),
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
