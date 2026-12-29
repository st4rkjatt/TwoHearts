import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
  Param,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
  Optional,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';

import { JwtAccessGuard } from '../auth/auth.guard';
import { AuthenticatedRequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { CouplesService } from '../couples/couples.service';
import { PairMetrics } from '../metrics/pair-metrics';
import { NotificationsService } from '../notifications/notifications.service';
import { chatTag, noteTag, reactionAlertId, reactionTag } from '../notifications/push-alerts';
import {
  ClearMessagesDto,
  DeleteMessageDto,
  EditMessageDto,
  ListMessagesDto,
  SearchMessagesDto,
  SeenMessagesDto,
  SendFileDto,
  SendMessageDto,
  SetChatKeyDto,
  SetReactionDto,
} from './message.dto';
import { MessagesGateway } from './messages.gateway';
import { MAX_FILE_BYTES, MessagesService } from './messages.service';

/** Where a tapped notification leads: love notes have a page of their own, the chat is in Talk. */
const pageOf = ({ id, kind }: { id: string; kind: string }): string =>
  kind === 'love-note' ? `/chat?kind=love-note&messageId=${encodeURIComponent(id)}` : '/talk';

@Controller('messages')
@UseGuards(JwtAccessGuard)
export class MessagesController {
  constructor(
    private readonly messages: MessagesService,
    private readonly gateway: MessagesGateway,
    private readonly couples: CouplesService,
    private readonly notifications: NotificationsService,
    @Optional() private readonly metrics?: PairMetrics,
  ) {}

  @Get()
  async list(@CurrentUser() user: AuthenticatedRequestUser, @Query() query: ListMessagesDto) {
    return {
      success: true,
      data: await this.messages.list(user, query.before, query.kind, query.since),
    };
  }

  @Get('search')
  async search(@CurrentUser() user: AuthenticatedRequestUser, @Query() query: SearchMessagesDto) {
    return { success: true, data: { messages: await this.messages.search(user, query.q) } };
  }

  @Get('keys')
  async keys(@CurrentUser() user: AuthenticatedRequestUser) {
    return { success: true, data: await this.messages.chatKeys(user) };
  }

  @Put('key')
  async setKey(@CurrentUser() user: AuthenticatedRequestUser, @Body() input: SetChatKeyDto) {
    const { isNew, ...key } = await this.messages.setChatKey(user, input.publicKey);
    if (isNew) this.gateway.broadcastChatKey(key);
    return { success: true, data: await this.messages.chatKeys(user) };
  }

  @Get(':id/file')
  async file(@CurrentUser() user: AuthenticatedRequestUser, @Param('id') id: string) {
    const { stream, attachment } = await this.messages.openFile(user, id);
    return new StreamableFile(stream, {
      type: attachment.mime,
      length: attachment.size,
      disposition: `attachment; filename*=UTF-8''${encodeURIComponent(attachment.name)}`,
    });
  }

  @Post('file')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_FILE_BYTES, files: 1 } }))
  async sendFile(
    @CurrentUser() user: AuthenticatedRequestUser,
    @Body() input: SendFileDto,
    @UploadedFile() file?: { buffer: Buffer; mimetype: string; size: number },
  ) {
    return this.announce(user, await this.messages.sendFile(user, input, file));
  }

  @Post(':id/burst')
  @HttpCode(200)
  async burst(@CurrentUser() user: AuthenticatedRequestUser, @Param('id') id: string) {
    this.gateway.broadcastBurst(await this.messages.burst(user, id));
    return { success: true, data: {} };
  }

  @Post()
  async send(@CurrentUser() user: AuthenticatedRequestUser, @Body() input: SendMessageDto) {
    return this.announce(user, await this.messages.send(user, input));
  }

  private async announce(
    user: AuthenticatedRequestUser,
    result: Awaited<ReturnType<MessagesService['send']>>,
  ) {
    if (result.created) {
      this.gateway.broadcastCreated(result.message.coupleId, result.message);
      this.metrics?.gesture(result.message.coupleId, user.id);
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
            // The inbox and the push say that something came, never sealed words.
            content: result.message.sealed ? '' : result.message.content,
          });
          if (created.created) {
            this.gateway.broadcastNotification(recipientUserId, {
              notification: created.notification,
              unreadCount: created.unreadCount,
            });
            const isNote = result.message.kind === 'love-note';
            // Not waited for: the message is saved, whatever Google answers.
            void this.notifications
              .sendAlertPush(recipientUserId, isNote ? 'love-note' : 'message', {
                alertId: result.message.id,
                coupleId: result.message.coupleId,
                route: pageOf(result.message),
                tag: (isNote ? noteTag : chatTag)(result.message.coupleId),
              })
              .catch(() => undefined);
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
    this.gateway.broadcastUpdated(
      message.coupleId,
      message,
      await this.messages.hiddenFor(message.id),
    );
    if (input.emoji && message.senderUserId !== user.id) {
      this.metrics?.gesture(message.coupleId, user.id);
      try {
        const created = await this.notifications.notifyMessageReaction({
          recipientUserId: message.senderUserId,
          actorUserId: user.id,
          coupleId: message.coupleId,
          messageId: message.id,
          emoji: input.emoji,
          messageContent: message.sealed ? '' : message.content,
        });
        if (created.created) {
          this.gateway.broadcastNotification(message.senderUserId, {
            notification: created.notification,
            unreadCount: created.unreadCount,
          });
          void this.notifications
            .sendAlertPush(message.senderUserId, 'reaction', {
              alertId: reactionAlertId(message.id),
              coupleId: message.coupleId,
              route: pageOf(message),
              tag: reactionTag(message.coupleId),
            })
            .catch(() => undefined);
        }
      } catch {
        // Notification creation must not fail reaction updates.
      }
    }
    return { success: true, data: { message } };
  }

  @Patch(':id')
  async edit(
    @CurrentUser() user: AuthenticatedRequestUser,
    @Param('id') id: string,
    @Body() input: EditMessageDto,
  ) {
    const message = await this.messages.edit(user, id, input.content, input.sealed);
    this.gateway.broadcastUpdated(
      message.coupleId,
      message,
      await this.messages.hiddenFor(message.id),
    );
    try {
      await this.notifications.updateMessageNotification(
        message.id,
        message.sealed ? 'Open Chat to read it' : message.content,
      );
    } catch {
      // The old words in the inbox must not fail the edit.
    }
    return { success: true, data: { message } };
  }

  @Post('seen')
  @HttpCode(200)
  async seen(@CurrentUser() user: AuthenticatedRequestUser, @Body() input: SeenMessagesDto) {
    const { isNew, ...seen } = await this.messages.markSeen(user, input.upTo);
    if (isNew) this.gateway.broadcastSeen(seen);
    try {
      const read = await this.messages.readOf(
        await this.notifications.unreadMessageIds(user.id, seen.coupleId),
        seen,
      );
      if (read.length > 0) {
        const unreadCount = await this.notifications.markMessagesRead(user.id, read);
        this.gateway.broadcastNotificationRead(user.id, { unreadCount });
      }
    } catch {
      // The eye on the message matters more than the badge, which the next look puts right.
    }
    return { success: true, data: { upTo: seen.upTo } };
  }

  @Post('clear')
  @HttpCode(200)
  async clear(@CurrentUser() user: AuthenticatedRequestUser, @Body() input: ClearMessagesDto) {
    const { coupleId, upTo, erased } = await this.messages.clear(user, input.scope, input.upTo);
    this.gateway.broadcastRemoved({ coupleId, upTo }, input.scope === 'me' ? user.id : undefined);
    await this.forget(erased);
    return { success: true, data: { upTo } };
  }

  @Delete(':id')
  async remove(
    @CurrentUser() user: AuthenticatedRequestUser,
    @Param('id') id: string,
    @Query() query: DeleteMessageDto,
  ) {
    const removed = await this.messages.remove(user, id, query.scope);
    this.gateway.broadcastRemoved(removed, query.scope === 'me' ? user.id : undefined);
    if (query.scope === 'both') await this.forget([removed.id]);
    return { success: true, data: { id: removed.id } };
  }

  /** The inbox quotes the words of a message: those go with it. */
  private async forget(messageIds: string[]): Promise<void> {
    if (messageIds.length === 0) return;
    try {
      const updates = await this.notifications.deleteMessageNotifications(messageIds);
      for (const { userId, unreadCount } of updates)
        this.gateway.broadcastNotificationRead(userId, { unreadCount });
    } catch {
      // The message itself is gone already.
    }
  }
}
