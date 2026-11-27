import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';

import { JwtAccessGuard } from '../auth/auth.guard';
import { AuthenticatedRequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { UpdateMoodDto, UpdateProfileDto } from './users.dto';
import { UsersService } from './users.service';

@Controller('users')
@UseGuards(JwtAccessGuard)
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('me')
  async getMe(@CurrentUser() currentUser: AuthenticatedRequestUser) {
    const user = await this.usersService.findById(currentUser.id);
    return { success: true, data: { user: this.usersService.toPublicUser(user) } };
  }

  @Patch('me')
  async updateMe(
    @CurrentUser() currentUser: AuthenticatedRequestUser,
    @Body() input: UpdateProfileDto,
  ) {
    const user = await this.usersService.updateById(currentUser.id, input);
    return { success: true, data: { user: this.usersService.toPublicUser(user) } };
  }

  @Patch('me/mood')
  async updateMood(
    @CurrentUser() currentUser: AuthenticatedRequestUser,
    @Body() input: UpdateMoodDto,
  ) {
    const user = await this.usersService.updateById(currentUser.id, {
      mood: input.shareMood ? input.mood : undefined,
      shareMood: input.shareMood,
    });
    return { success: true, data: { user: this.usersService.toPublicUser(user) } };
  }
}
