import { Body, Controller, Get, Header, Post, UseGuards } from '@nestjs/common';
import { IsOptional, IsString, MaxLength } from 'class-validator';

import { JwtAccessGuard } from '../auth/auth.guard';
import type { AuthenticatedRequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { AccountDeletionService } from './account-deletion.service';

export class AskDeletionDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

@Controller('account-deletion')
@UseGuards(JwtAccessGuard)
export class AccountDeletionController {
  constructor(private readonly deletion: AccountDeletionService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async mine(@CurrentUser() user: AuthenticatedRequestUser) {
    return { success: true, data: { request: await this.deletion.mine(user) } };
  }

  @Post()
  async ask(@CurrentUser() user: AuthenticatedRequestUser, @Body() { reason }: AskDeletionDto) {
    return { success: true, data: { request: await this.deletion.ask(user, reason) } };
  }
}
