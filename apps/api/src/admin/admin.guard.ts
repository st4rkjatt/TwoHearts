import {
  applyDecorators,
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';

import { AdminDoor } from './admin-door';
import { AdminAuthService, type CurrentAdminUser } from './admin-auth.service';
import { may, type AdminPermission } from './admin-roles';

const NEEDS = 'admin:needs';
type AdminRequest = Request & { admin?: CurrentAdminUser };

export const bearerOf = (request: Request): string =>
  /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1] ?? '';

@Injectable()
export class AdminGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly admins: AdminAuthService,
    private readonly door: AdminDoor,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<AdminRequest>();
    http.getResponse<Response>().setHeader('Cache-Control', 'no-store');
    this.door.assertOpenTo(request.ip);
    const admin = await this.admins.whoIs(bearerOf(request));
    if (!admin) throw new UnauthorizedException('Please sign in again');
    const needs = this.reflector.getAllAndOverride<AdminPermission | 'nothing' | undefined>(NEEDS, [
      context.getHandler(),
      context.getClass(),
    ]);
    // An address that does not say what it needs stays closed.
    if (!needs || (needs !== 'nothing' && !may(admin.role, needs))) {
      throw new ForbiddenException('Your role does not include this');
    }
    request.admin = admin;
    return true;
  }
}

/** Only for the team, and only with this permission. "nothing": everybody who is signed in. */
export const AdminOnly = (needs: AdminPermission | 'nothing') =>
  applyDecorators(SetMetadata(NEEDS, needs), UseGuards(AdminGuard));

export const CurrentAdmin = createParamDecorator(
  (_data: unknown, context: ExecutionContext): CurrentAdminUser =>
    context.switchToHttp().getRequest<AdminRequest>().admin!,
);
