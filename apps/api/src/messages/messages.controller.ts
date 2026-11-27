import { Body, Controller, Get, Patch, Post, Query, UseGuards, Param } from '@nestjs/common';

import { JwtAccessGuard } from '../auth/auth.guard';
import { AuthenticatedRequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { CouplesService } from '../couples/couples.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ListMessagesDto, SendMessageDto, SetReactionDto } from './message.dto';
import { MessagesGateway } from './messages.gateway';
import { MessagesService } from './messages.service';

@Controller('messages')
@UseGuards(JwtAccessGuard)
export class MessagesController {
  constructor(
    private readonly messages: MessagesService,
    private readonly gateway: MessagesGateway,
    private readonly couples: CouplesService,
    private readonly notifications: NotificationsService,
  ) {}

  @Get()
  async list(@CurrentUser() user: AuthenticatedRequestUser, @Query() query: ListMessagesDto) {
    return { success: true, data: await this.messages.list(user, query.before, query.kind) };
  }

  @Post()
  async send(@CurrentUser() user: AuthenticatedRequestUser, @Body() input: SendMessageDto) {
    const result = await this.messages.send(user, input);
    if (result.created) {
      this.gateway.broadcastCreated(result.message.coupleId, result.message);
      try {
        const couple = await this.couples.getMyCouple(user);
        const recipientUserId = couple?.partner?.id;
        if (recipientUserId) {
          const created = await this.notifications.notifyMessageSent({
            recipientUserId,
            actorUserId: user.id,
            coupleId: result.message.coupleId,
            messageId: result.message.id,
            kind: result.message.kind,
            content: result.message.content,
          });
          if (created.created) {
            this.gateway.broadcastNotification(recipientUserId, {
              notification: created.notification,
              unreadCount: created.unreadCount,
            });
          }
        }
      } catch {
        // Notification creation must not fail private message delivery.
      }
    }
    return { success: true, data: { message: result.message, duplicate: !result.created } };
  }

  @Patch(':id/reaction')
  async react(
    @CurrentUser() user: AuthenticatedRequestUser,
    @Param('id') id: string,
    @Body() input: SetReactionDto,
  ) {
    const message = await this.messages.setReaction(user, id, input.emoji);
    this.gateway.broadcastReaction(message.coupleId, message);
    if (input.emoji && message.senderUserId !== user.id) {
      try {
        const created = await this.notifications.notifyMessageReaction({
          recipientUserId: message.senderUserId,
          actorUserId: user.id,
          coupleId: message.coupleId,
          messageId: message.id,
          emoji: input.emoji,
          messageContent: message.content,
        });
        if (created.created) {
          this.gateway.broadcastNotification(message.senderUserId, {
            notification: created.notification,
            unreadCount: created.unreadCount,
          });
        }
      } catch {
        // Notification creation must not fail reaction updates.
      }
    }
    return { success: true, data: { message } };
  }
}
