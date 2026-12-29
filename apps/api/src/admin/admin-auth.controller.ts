import { Body, Controller, Delete, Get, HttpCode, Ip, Param, Post, Req } from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import type { Request } from 'express';

import { SinceDto } from '../common/paging';
import { AdminAuthService, toProfile, type CurrentAdminUser } from './admin-auth.service';
import { AdminPeopleService } from './admin-people.service';
import { AdminOnly, bearerOf, CurrentAdmin } from './admin.guard';
import { ACTION_GROUPS } from './admin.store';

const lower = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toLowerCase() : value;
const digits = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.replace(/\s/g, '') : value;

export class EmailDto {
  @Transform(lower) @IsEmail() @MaxLength(200) email!: string;
}
export class AdminSignInDto extends EmailDto {
  @IsString() @MinLength(1) @MaxLength(200) password!: string;
  @Transform(digits)
  @Matches(/^\d{6}$/, { message: 'The code has 6 digits' })
  code!: string;
}
export class MemberDto {
  @IsString() @MinLength(1) @MaxLength(64) id!: string;
}
export class ActivityQueryDto extends SinceDto {
  @IsOptional() @IsIn(Object.keys(ACTION_GROUPS)) about?: keyof typeof ACTION_GROUPS;
}

@Controller('admin/auth')
export class AdminAuthController {
  constructor(private readonly admins: AdminAuthService) {}

  @Post('sign-in')
  @HttpCode(200)
  async signIn(@Body() input: AdminSignInDto, @Ip() ip?: string) {
    return { success: true, data: await this.admins.signIn(input, ip) };
  }

  @Get('me')
  @AdminOnly('nothing')
  me(@CurrentAdmin() admin: CurrentAdminUser) {
    return { success: true, data: { admin: toProfile(admin) } };
  }

  @Post('sign-out')
  @HttpCode(200)
  @AdminOnly('nothing')
  async signOut(@Req() request: Request) {
    await this.admins.signOut(bearerOf(request));
    return { success: true, data: {} };
  }
}

/** Looks and removes. Adding somebody or giving a role has no address: see make-admin.ts. */
@Controller('admin/team')
@AdminOnly('team')
export class AdminTeamController {
  constructor(private readonly admins: AdminAuthService) {}

  @Get()
  async all() {
    return { success: true, data: { people: await this.admins.team() } };
  }

  @Delete(':id')
  async remove(@CurrentAdmin() by: CurrentAdminUser, @Param() { id }: MemberDto) {
    await this.admins.remove(by, id);
    return { success: true, data: {} };
  }
}

@Controller('admin/activity')
@AdminOnly('activity')
export class AdminActivityController {
  constructor(private readonly people: AdminPeopleService) {}

  @Post('search')
  @HttpCode(200)
  async lines(@Body() query: ActivityQueryDto) {
    return { success: true, data: await this.people.activity(query) };
  }
}
