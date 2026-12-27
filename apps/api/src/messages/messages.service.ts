import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import { AuthenticatedRequestUser } from '../auth/auth.types';
import { CouplesService } from '../couples/couples.service';
import { CHAT_KEYS, ChatKeys, keysOf, SEALED_TEXT } from './chat-keys';
import { RemoveScope, SendFileDto } from './message.dto';
import { MESSAGE_FILES, MessageFiles } from './message-files';
import { MessageKind } from './message.schema';
import {
  MessageCursor,
  MESSAGES_REPOSITORY,
  MessagesRepository,
  StoredMessage,
} from './messages.repository';
import { MessageRateLimiter } from './message-rate-limiter';

const PAGE_SIZE = 30;
const MAX_FOUND = 50;
/** 15 MB, and a little for what sealing adds. */
export const MAX_FILE_BYTES = 15 * 1024 * 1024 + 1024;
const SAYS = { voice: '🎤 Voice message', image: '📷 Photo' };
/** Shown by the phone itself; anything else is only ever a download. */
const SHOWN = /^(image\/(jpeg|png|webp|gif)|audio\/[\w.+-]+)$/;
/** More changes than this, and the phone loads its chat afresh. */
const MAX_CHANGES = 200;
/** Writes that were still on their way when the last answer was made. */
const CHANGES_OVERLAP_MS = 5_000;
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
    @Inject(MESSAGE_FILES) private readonly files: MessageFiles,
    @Inject(CHAT_KEYS) private readonly keys: ChatKeys,
  ) {}

  /** The public keys of the two phones. Without the partner's nothing can be sealed for them. */
  async chatKeys(user: AuthenticatedRequestUser) {
    const { partner } = await this.coupleFor(user);
    const [mine, theirs] = await Promise.all([
      this.keys.get(user.id),
      partner ? this.keys.get(partner.id) : undefined,
    ]);
    return { mine: mine ?? null, partner: theirs ?? null };
  }

  /** Answers the couple to tell when it is a new key, so that the partner seals with it at once. */
  async setChatKey(user: AuthenticatedRequestUser, publicKey: string) {
    const { id: coupleId } = await this.coupleFor(user);
    const isNew = await this.keys.set(user.id, publicKey);
    return { isNew, coupleId, userId: user.id, publicKey };
  }

  /** Sealed for a key that is no longer in use it could never be read: the app seals it again. */
  private async assertReadable(user: AuthenticatedRequestUser, sealed?: string): Promise<void> {
    if (!sealed) return;
    const { from, to } = keysOf(sealed);
    const { mine, partner } = await this.chatKeys(user);
    if (from !== mine || to !== partner) throw new ConflictException('The chat key has changed');
  }

  private async coupleIdFor(user: AuthenticatedRequestUser): Promise<string> {
    return (await this.coupleFor(user)).id;
  }

  private async coupleFor(user: AuthenticatedRequestUser) {
    const couple = await this.couplesService.getMyCouple(user);
    if (!couple || couple.status !== 'connected' || couple.memberCount !== 2) {
      throw new ForbiddenException('Connect with a partner to use private messages');
    }
    return couple;
  }

  async send(
    user: AuthenticatedRequestUser,
    input: {
      kind: MessageKind;
      content: string;
      clientMessageId: string;
      coupleId?: string;
      sealed?: string;
    },
  ) {
    const coupleId = await this.coupleIdFor(user);
    if (input.coupleId && input.coupleId !== coupleId)
      throw new ForbiddenException('This message was written for another connection');
    const content = input.sealed ? SEALED_TEXT : input.content.trim();
    if (!content || content.length > 2000)
      throw new BadRequestException('Message must contain 1–2000 characters');
    const existing = await this.repository.findByClientId(coupleId, user.id, input.clientMessageId);
    if (existing) return { message: existing, created: false };
    await this.assertReadable(user, input.sealed);
    this.limiter.assertAllowed(user.id);
    const message = await this.repository.create({
      ...input,
      content,
      coupleId,
      senderUserId: user.id,
    });
    return { message, created: true };
  }

  async sendFile(
    user: AuthenticatedRequestUser,
    input: SendFileDto,
    file?: { buffer: Buffer; mimetype: string; size: number },
  ) {
    const coupleId = await this.coupleIdFor(user);
    if (input.coupleId && input.coupleId !== coupleId)
      throw new ForbiddenException('This message was written for another connection');
    if (!file?.size) throw new BadRequestException('The file is empty');
    const { clientMessageId, sealed } = input;
    // Of a sealed one only the size is known here.
    const type = sealed ? 'file' : input.type;
    const existing = await this.repository.findByClientId(coupleId, user.id, clientMessageId);
    if (existing) return { message: existing, created: false };
    await this.assertReadable(user, sealed);
    this.limiter.assertAllowed(user.id);
    // A name, never a path.
    const name =
      (sealed ? 'sealed' : (input.name ?? '')).replace(/[\\/\p{Cc}]/gu, ' ').trim() || 'file';
    const fileId = await this.files.save(file.buffer);
    try {
      const message = await this.repository.create({
        kind: 'chat',
        content: sealed ? SEALED_TEXT : type === 'file' ? `📎 ${name}` : SAYS[type],
        ...(sealed ? { sealed } : {}),
        clientMessageId,
        coupleId,
        senderUserId: user.id,
        attachment: {
          fileId,
          type,
          name,
          mime: !sealed && SHOWN.test(file.mimetype) ? file.mimetype : 'application/octet-stream',
          size: file.size,
          ...(type === 'voice' && input.seconds ? { seconds: Math.round(+input.seconds) } : {}),
        },
      });
      // Sent twice at once: the first one won.
      const created = message.attachment?.fileId === fileId;
      if (!created) await this.files.remove([fileId]);
      return { message, created };
    } catch (error) {
      await this.files.remove([fileId]);
      throw error;
    }
  }

  async openFile(user: AuthenticatedRequestUser, messageId: string) {
    const { message, hiddenFor } = await this.find(user, messageId);
    const stream =
      message.attachment && !hiddenFor.includes(user.id)
        ? this.files.open(message.attachment.fileId)
        : undefined;
    if (!stream) throw new NotFoundException('File is not available');
    return { stream, attachment: message.attachment! };
  }

  async search(user: AuthenticatedRequestUser, words: string) {
    const coupleId = await this.coupleIdFor(user);
    return this.repository.search(coupleId, words, user.id, MAX_FOUND);
  }

  /** The chat was on their screen up to this moment. */
  async markSeen(user: AuthenticatedRequestUser, upTo: string) {
    const coupleId = await this.coupleIdFor(user);
    const until = new Date(Math.min(new Date(upTo).getTime(), Date.now()));
    const isNew = await this.repository.markSeen(coupleId, user.id, until);
    return { coupleId, userId: user.id, upTo: until.toISOString(), isNew };
  }

  /** Which of these messages were on their screen by then. A later one stays unread. */
  async readOf(
    messageIds: string[],
    { coupleId, upTo }: { coupleId: string; upTo: string },
  ): Promise<string[]> {
    if (messageIds.length === 0) return [];
    return this.repository.writtenBy(coupleId, messageIds, new Date(upTo));
  }

  /** An emoji in the chat was tapped: it plays on both phones. */
  async burst(user: AuthenticatedRequestUser, messageId: string) {
    const { message } = await this.find(user, messageId);
    if (message.deletedAt) throw new ForbiddenException('Message is not available');
    this.limiter.assertAllowed(`burst:${user.id}`);
    return { coupleId: message.coupleId, id: message.id, userId: user.id };
  }

  async list(user: AuthenticatedRequestUser, before?: string, kind?: MessageKind, since?: string) {
    const { id: coupleId, partner } = await this.coupleFor(user);
    const now = new Date();
    const seenUpTo = partner && (await this.repository.seenUpTo(coupleId, partner.id));
    const messages = await this.repository.list(
      coupleId,
      PAGE_SIZE,
      decodeCursor(before),
      kind,
      user.id,
    );
    const changes = since
      ? await this.repository.changedSince(
          coupleId,
          new Date(new Date(since).getTime() - CHANGES_OVERLAP_MS),
          user.id,
          MAX_CHANGES,
        )
      : undefined;
    return {
      now: now.toISOString(),
      /** How far the partner has seen the chat. */
      seenUpTo: seenUpTo?.toISOString() ?? null,
      ...(changes ? { changes } : {}),
      messages,
      nextCursor:
        messages.length === PAGE_SIZE && messages.at(-1) ? encodeCursor(messages.at(-1)!) : null,
    };
  }

  async setReaction(user: AuthenticatedRequestUser, messageId: string, emoji?: string) {
    const { message, hiddenFor } = await this.find(user, messageId);
    if (message.deletedAt || hiddenFor.includes(user.id))
      throw new ForbiddenException('Message is not available');
    const updated = await this.repository.setReaction(messageId, user.id, emoji);
    if (!updated) throw new ForbiddenException('Message is not available');
    return updated;
  }

  /** Who must not hear of it again: they took it off their side. */
  async hiddenFor(messageId: string): Promise<string[]> {
    return this.repository.hiddenFor(messageId);
  }

  /** Only one's own words. */
  async edit(user: AuthenticatedRequestUser, messageId: string, content: string, sealed?: string) {
    const { message, hiddenFor } = await this.find(user, messageId);
    if (message.senderUserId !== user.id)
      throw new ForbiddenException('Only the one who wrote it can edit a message');
    if (message.deletedAt || hiddenFor.includes(user.id))
      throw new ForbiddenException('Message is not available');
    if (message.attachment) throw new BadRequestException('Only words can be edited');
    if (message.sealed && !sealed) throw new BadRequestException('Update the app to edit this');
    const clean = sealed ? SEALED_TEXT : content.trim();
    if (!clean || clean.length > 2000)
      throw new BadRequestException('Message must contain 1–2000 characters');
    if (sealed ? sealed === message.sealed : clean === message.content) return message;
    await this.assertReadable(user, sealed);
    this.limiter.assertAllowed(user.id);
    const updated = await this.repository.edit(messageId, clean, sealed);
    if (!updated) throw new ForbiddenException('Message is not available');
    return updated;
  }

  /** Off one's own side: any message. For both: only one's own. Asking again changes nothing. */
  async remove(user: AuthenticatedRequestUser, messageId: string, scope: RemoveScope) {
    const { message } = await this.find(user, messageId);
    if (scope === 'both') {
      if (message.senderUserId !== user.id)
        throw new ForbiddenException('Only the one who wrote it can delete a message for both');
      if (!message.deletedAt) await this.repository.erase(messageId);
      if (message.attachment) await this.files.remove([message.attachment.fileId]);
    } else {
      await this.repository.hide(messageId, user.id);
    }
    return { coupleId: message.coupleId, id: messageId };
  }

  /** The chat up to a moment, off one's own side or for both. What came later stays. */
  async clear(user: AuthenticatedRequestUser, scope: RemoveScope, upTo: string) {
    const coupleId = await this.coupleIdFor(user);
    const until = new Date(Math.min(new Date(upTo).getTime(), Date.now()));
    let erased: string[] = [];
    if (scope === 'both') {
      const gone = await this.repository.eraseUpTo(coupleId, until);
      erased = gone.map(({ id }) => id);
      await this.files.remove(gone.flatMap(({ fileId }) => (fileId ? [fileId] : [])));
    } else await this.repository.hideUpTo(coupleId, until, user.id);
    return { coupleId, upTo: until.toISOString(), erased };
  }

  private async find(user: AuthenticatedRequestUser, messageId: string) {
    const coupleId = await this.coupleIdFor(user);
    const message = await this.repository.findById(messageId);
    if (!message || message.coupleId !== coupleId)
      throw new ForbiddenException('Message is not in your couple');
    return { message, hiddenFor: await this.repository.hiddenFor(messageId) };
  }
}
