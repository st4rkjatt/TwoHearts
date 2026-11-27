import { Body, Controller, Get, Patch, Post, Query, UseGuards, Param } from '@nestjs/common';

import { JwtAccessGuard } from '../auth/auth.guard';
import { AuthenticatedRequestUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { ListMessagesDto, SendMessageDto, SetReactionDto } from './message.dto';
import { MessagesGateway } from './messages.gateway';
import { MessagesService } from './messages.service';

@Controller('messages')
@UseGuards(JwtAccessGuard)
export class MessagesController {
  constructor(
    private readonly messages: MessagesService,
    private readonly gateway: MessagesGateway,
  ) {}

  @Get()
  async list(@CurrentUser() user: AuthenticatedRequestUser, @Query() query: ListMessagesDto) {
    return { success: true, data: await this.messages.list(user, query.before, query.kind) };
  }

  @Post()
  async send(@CurrentUser() user: AuthenticatedRequestUser, @Body() input: SendMessageDto) {
    const result = await this.messages.send(user, input);
    if (result.created) this.gateway.broadcastCreated(result.message.coupleId, result.message);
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
    return { success: true, data: { message } };
  }
}
