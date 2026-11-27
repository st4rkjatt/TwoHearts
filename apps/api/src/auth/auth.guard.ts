import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';

import { AuthTokenPayload, AuthenticatedRequestUser } from './auth.types';

type AuthenticatedRequest = Request & { user?: AuthenticatedRequestUser };

@Injectable()
export class JwtAccessGuard implements CanActivate {
  constructor(private readonly jwtService: JwtService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authorization = request.headers.authorization;
    const token = authorization?.startsWith('Bearer ')
      ? authorization.slice('Bearer '.length).trim()
      : undefined;
    if (!token) throw new UnauthorizedException('Bearer access token required');

    try {
      const payload = await this.jwtService.verifyAsync<AuthTokenPayload>(token);
      if (payload.kind !== 'access' || !payload.sub || !payload.email) {
        throw new UnauthorizedException('Invalid access token');
      }
      request.user = { id: payload.sub, email: payload.email };
      return true;
    } catch {
      throw new UnauthorizedException('Invalid or expired access token');
    }
  }
}
