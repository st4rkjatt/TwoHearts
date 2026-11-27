import {
  Body,
  Controller,
  forwardRef,
  Get,
  Inject,
  Optional,
  Patch,
  UseGuards,
} from '@nestjs/common';

import { JwtAccessGuard } from '../auth/auth.guard';
import { AuthenticatedRequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { CouplesService } from '../couples/couples.service';
import { MessagesGateway } from '../messages/messages.gateway';
import { NotificationsService } from '../notifications/notifications.service';
import { UpdateMoodDto, UpdateProfileDto } from './users.dto';
import { UsersService } from './users.service';

function poseForMood(mood?: string): string {
  if (mood === 'angry') return 'AngryCrossedArms';
  if (mood === 'missing') return 'MissingPouting';
  if (mood === 'sad') return 'SadDroopy';
  if (mood === 'happy' || mood === 'loved' || mood === 'playful') return 'HappyMakeUp';
  return 'IdleBreathing';
}

@Controller('users')
@UseGuards(JwtAccessGuard)
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    @Optional()
    @Inject(forwardRef(() => CouplesService))
    private readonly couplesService?: CouplesService,
    @Optional()
    @Inject(forwardRef(() => MessagesGateway))
    private readonly gateway?: MessagesGateway,
    @Optional()
    @Inject(forwardRef(() => NotificationsService))
    private readonly notifications?: NotificationsService,
  ) {}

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

    if (this.couplesService) {
      try {
        const couple = await this.couplesService.getMyCouple(currentUser);
        if (couple?.status === 'connected' && couple.partner) {
          this.gateway?.broadcastMoodUpdate(couple.id, {
            userId: user.id,
            ...(user.shareMood && user.mood ? { mood: user.mood } : {}),
            shareMood: user.shareMood === true,
            displayName: user.displayName,
            ...(input.message ? { message: input.message } : {}),
            updatedAt: user.updatedAt.toISOString(),
          });
          if (input.shareMood && input.mood && this.notifications) {
            const created = await this.notifications.notifyMoodUpdate({
              recipientUserId: couple.partner.id,
              actorUserId: user.id,
              coupleId: couple.id,
              mood: input.mood,
              message: input.message,
            });
            if (created.created) {
              this.gateway?.broadcastNotification(couple.partner.id, {
                notification: created.notification,
                unreadCount: created.unreadCount,
              });
            }
            await this.notifications.sendMoodCard(couple.partner.id, {
              eventId: created.eventId,
              senderName: created.actorName,
              mood: input.mood,
              pose: poseForMood(input.mood),
              message: created.body,
              actionType: 'mood',
            });
          }
        }
      } catch {
        // Mood update succeeds even if realtime notification dispatch fails.
      }
    }

    return { success: true, data: { user: this.usersService.toPublicUser(user) } };
  }
}
