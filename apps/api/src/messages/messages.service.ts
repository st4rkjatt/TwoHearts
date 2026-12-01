import { BadRequestException, ForbiddenException, Inject, Injectable } from '@nestjs/common';

import { AuthenticatedRequestUser } from '../auth/auth.types';
import { CouplesService } from '../couples/couples.service';
import { MessageKind } from './message.schema';
import {
  MessageCursor,
  MESSAGES_REPOSITORY,
  MessagesRepository,
  StoredMessage,
} from './messages.repository';
import { MessageRateLimiter } from './message-rate-limiter';

const PAGE_SIZE = 30;
function encodeCursor(message: StoredMessage): string {
  return Buffer.from(JSON.stringify([message.createdAt.toISOString(), message.id])).toString(
    'base64url',
  );
}
function decodeCursor(value?: string): MessageCursor | undefined {
  if (!value) return undefined;
  try {
    const [date, id] = JSON.parse(Buffer.from(value, 'base64url').toString()) as [string, string];
    const createdAt = new Date(date);
    if (!Number.isFinite(createdAt.getTime()) || typeof id !== 'string') throw new Error('Invalid');
    return { createdAt, id };
  } catch {
    throw new BadRequestException('Invalid message cursor');
  }
}

@Injectable()
export class MessagesService {
  constructor(
    private readonly couplesService: CouplesService,
    @Inject(MESSAGES_REPOSITORY) private readonly repository: MessagesRepository,
    private readonly limiter: MessageRateLimiter,
  ) {}

  private async coupleIdFor(user: AuthenticatedRequestUser): Promise<string> {
    const couple = await this.couplesService.getMyCouple(user);
    if (!couple || couple.status !== 'connected' || couple.memberCount !== 2) {
      throw new ForbiddenException('Connect with a partner to use private messages');
    }
    return couple.id;
  }

  async send(
    user: AuthenticatedRequestUser,
    input: { kind: MessageKind; content: string; clientMessageId: string; coupleId?: string },
  ) {
    const coupleId = await this.coupleIdFor(user);
    if (input.coupleId && input.coupleId !== coupleId)
      throw new ForbiddenException('This message was written for another connection');
    const content = input.content.trim();
    if (!content || content.length > 2000)
      throw new BadRequestException('Message must contain 1–2000 characters');
    const existing = await this.repository.findByClientId(coupleId, user.id, input.clientMessageId);
    if (existing) return { message: existing, created: false };
    this.limiter.assertAllowed(user.id);
    const message = await this.repository.create({
      ...input,
      content,
      coupleId,
      senderUserId: user.id,
    });
    return { message, created: true };
  }

  async list(user: AuthenticatedRequestUser, before?: string, kind?: MessageKind) {
    const coupleId = await this.coupleIdFor(user);
    const messages = await this.repository.list(coupleId, PAGE_SIZE, decodeCursor(before), kind);
    return {
      messages,
      nextCursor:
        messages.length === PAGE_SIZE && messages.at(-1) ? encodeCursor(messages.at(-1)!) : null,
    };
  }

  async setReaction(user: AuthenticatedRequestUser, messageId: string, emoji?: string) {
    const coupleId = await this.coupleIdFor(user);
    const message = await this.repository.findById(messageId);
    if (!message || message.coupleId !== coupleId)
      throw new ForbiddenException('Message is not in your couple');
    const updated = await this.repository.setReaction(messageId, user.id, emoji);
    if (!updated) throw new ForbiddenException('Message is not available');
    return updated;
  }
}
