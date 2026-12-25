import { Body, Controller, Get, Header, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { IsEmail, IsMongoId } from 'class-validator';

import { AccountDeletionService } from '../account-deletion/account-deletion.service';
import { AdminGuard } from './admin.guard';

export class AskedByEmailDto {
  @IsEmail()
  email!: string;
}

export class PersonDto {
  @IsMongoId()
  userId!: string;
}

@Controller('admin/deletions')
@UseGuards(AdminGuard)
export class AdminController {
  constructor(private readonly deletion: AccountDeletionService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async all() {
    return { success: true, data: { requests: await this.deletion.all() } };
  }

  /** For someone who wrote an email instead of asking in the app. */
  @Post()
  @HttpCode(200)
  async add(@Body() { email }: AskedByEmailDto) {
    return { success: true, data: { request: await this.deletion.askedByEmail(email) } };
  }

  @Post(':userId/switch-off')
  @HttpCode(200)
  async switchOff(@Param() { userId }: PersonDto) {
    return { success: true, data: { request: await this.deletion.switchOff(userId) } };
  }

  @Post(':userId/delete')
  @HttpCode(200)
  async erase(@Param() { userId }: PersonDto) {
    return { success: true, data: { request: await this.deletion.erase(userId) } };
  }
}
