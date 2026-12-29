import { BadRequestException, ForbiddenException, Inject, Injectable } from '@nestjs/common';

import { AuthenticatedRequestUser } from '../auth/auth.types';
import { CouplesService } from '../couples/couples.service';
import {
  CreateDrawingDto,
  MarkDrawingDeliveredDto,
  MarkDrawingDismissedDto,
  MarkDrawingOpenedDto,
} from './drawing.dto';
import { DRAWINGS_REPOSITORY, DrawingsRepository, StoredDrawing } from './drawings.repository';

const MAX_DRAWING_BYTES = 200 * 1024;

function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: number }).code === 11000;
}

@Injectable()
export class DrawingsService {
  constructor(
    private readonly couplesService: CouplesService,
    @Inject(DRAWINGS_REPOSITORY) private readonly repository: DrawingsRepository,
  ) {}

  private async coupleFor(user: AuthenticatedRequestUser) {
    const couple = await this.couplesService.getMyCouple(user);
    if (!couple || couple.status !== 'connected' || couple.memberCount !== 2) {
      throw new ForbiddenException('Connect with a partner to share drawings');
    }
    return couple;
  }

  private async requireRecipientDrawing(
    user: AuthenticatedRequestUser,
    id: string,
  ): Promise<StoredDrawing> {
    const couple = await this.coupleFor(user);
    const drawing = await this.repository.findById(id);
    if (!drawing || drawing.coupleId !== couple.id || drawing.senderUserId === user.id) {
      throw new ForbiddenException('Drawing is not available to this partner');
    }
    return drawing;
  }

  async create(user: AuthenticatedRequestUser, input: CreateDrawingDto) {
    const couple = await this.coupleFor(user);
    const recipientUserId = couple.partner?.id;
    if (!recipientUserId) throw new ForbiddenException('Connect with a partner to share drawings');
    const totalPoints = input.strokes.reduce((total, stroke) => total + stroke.points.length, 0);
    if (
      totalPoints > 10_000 ||
      Buffer.byteLength(JSON.stringify(input), 'utf8') > MAX_DRAWING_BYTES
    ) {
      throw new BadRequestException('Drawing exceeds the supported size');
    }
    const existing = await this.repository.findByClientId(
      couple.id,
      user.id,
      input.clientDrawingId,
    );
    if (existing) return { drawing: existing, duplicate: true, recipientUserId };
    try {
      const drawing = await this.repository.create({
        ...input,
        // The database keeps a missing emoji as null, and a phone reads that as the word.
        strokes: input.strokes.map(({ emoji, ...stroke }) => (emoji ? { ...stroke, emoji } : stroke)),
        coupleId: couple.id,
        senderUserId: user.id,
      });
      return { drawing, duplicate: false, recipientUserId };
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        const concurrent = await this.repository.findByClientId(
          couple.id,
          user.id,
          input.clientDrawingId,
        );
        if (concurrent) return { drawing: concurrent, duplicate: true, recipientUserId };
      }
      throw error;
    }
  }

  async list(user: AuthenticatedRequestUser, limit = 30) {
    const couple = await this.coupleFor(user);
    return this.repository.list(couple.id, Math.min(50, Math.max(1, limit)));
  }

  /** Who is asked to come and draw. */
  async partnerFor(
    user: AuthenticatedRequestUser,
  ): Promise<{ coupleId: string; partnerId: string }> {
    const couple = await this.couplesService.getMyCouple(user);
    if (couple?.status !== 'connected' || !couple.partner)
      throw new ForbiddenException('Connect with your partner first');
    return { coupleId: couple.id, partnerId: couple.partner.id };
  }

  async latestForWallpaper(user: AuthenticatedRequestUser) {
    const couple = await this.couplesService.getMyCouple(user);
    if (couple?.status !== 'connected' || !couple.partner) return { coupleId: null, drawing: null };
    const drawing = await this.repository.latestForLockScreen(couple.id, couple.partner.id);
    return { coupleId: couple.id, drawing: drawing ?? null };
  }

  async getAnalytics(user: AuthenticatedRequestUser) {
    const couple = await this.coupleFor(user);
    return this.repository.getAnalytics(couple.id);
  }

  async markDelivered(user: AuthenticatedRequestUser, id: string, input?: MarkDrawingDeliveredDto) {
    const drawing = await this.requireRecipientDrawing(user, id);
    const channel = !drawing.deliveryChannel ? input?.channel : undefined;
    const overlayOutcome =
      input?.overlayOutcome &&
      (!drawing.overlayOutcome || drawing.overlayOutcome === 'not_attempted')
        ? input.overlayOutcome
        : undefined;
    const updated = await this.repository.markDelivered(id, new Date(), {
      channel,
      overlayOutcome,
    });
    if (!updated) throw new ForbiddenException('Drawing is not available');
    return updated;
  }

  async markOpened(user: AuthenticatedRequestUser, id: string, input?: MarkDrawingOpenedDto) {
    const drawing = await this.requireRecipientDrawing(user, id);
    const source = !drawing.openSource ? input?.source : undefined;
    const updated = await this.repository.markOpened(id, new Date(), { source });
    if (!updated) throw new ForbiddenException('Drawing is not available');
    return updated;
  }

  async markDismissed(user: AuthenticatedRequestUser, id: string, input?: MarkDrawingDismissedDto) {
    const drawing = await this.requireRecipientDrawing(user, id);
    const overlayOutcome =
      input?.overlayOutcome &&
      (!drawing.overlayOutcome || drawing.overlayOutcome === 'not_attempted')
        ? input.overlayOutcome
        : undefined;
    const updated = await this.repository.markDismissed(id, new Date(), { overlayOutcome });
    if (!updated) throw new ForbiddenException('Drawing is not available');
    return updated;
  }

  /** Answers the partner's drawing with one emoji, another one, or none. */
  async react(user: AuthenticatedRequestUser, id: string, emoji?: string) {
    const drawing = await this.requireRecipientDrawing(user, id);
    if (drawing.reaction === emoji) return { drawing, changed: false };
    const updated = await this.repository.setReaction(id, emoji, new Date());
    if (!updated) throw new ForbiddenException('Drawing is not available');
    return { drawing: updated, changed: true };
  }

  async remove(user: AuthenticatedRequestUser, id: string): Promise<StoredDrawing> {
    const couple = await this.coupleFor(user);
    const drawing = await this.repository.findById(id);
    if (!drawing || drawing.coupleId !== couple.id) {
      throw new ForbiddenException('Drawing is not available to this couple');
    }
    const deleted = await this.repository.deleteById(id);
    if (!deleted) throw new ForbiddenException('Drawing is not available');
    return drawing;
  }
}
