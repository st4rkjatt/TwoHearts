import { BadRequestException, ForbiddenException, Inject, Injectable } from '@nestjs/common';

import { AuthenticatedRequestUser } from '../auth/auth.types';
import { CouplesService } from '../couples/couples.service';
import { CreateDrawingDto } from './drawing.dto';
import { DRAWINGS_REPOSITORY, DrawingsRepository } from './drawings.repository';

const MAX_DRAWING_BYTES = 200 * 1024;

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
    const drawing = await this.repository.create({
      ...input,
      strokes: input.strokes as unknown as Array<Record<string, unknown>>,
      coupleId: couple.id,
      senderUserId: user.id,
    });
    return { drawing, duplicate: false, recipientUserId };
  }

  async list(user: AuthenticatedRequestUser, limit = 30) {
    const couple = await this.coupleFor(user);
    return this.repository.list(couple.id, Math.min(50, Math.max(1, limit)));
  }

  async markDelivered(user: AuthenticatedRequestUser, id: string) {
    const couple = await this.coupleFor(user);
    const drawing = await this.repository.findById(id);
    if (!drawing || drawing.coupleId !== couple.id || drawing.senderUserId === user.id) {
      throw new ForbiddenException('Drawing is not available to this partner');
    }
    const updated = await this.repository.markDelivered(id, new Date());
    if (!updated) throw new ForbiddenException('Drawing is not available');
    return updated;
  }

  async markOpened(user: AuthenticatedRequestUser, id: string) {
    const couple = await this.coupleFor(user);
    const drawing = await this.repository.findById(id);
    if (!drawing || drawing.coupleId !== couple.id || drawing.senderUserId === user.id) {
      throw new ForbiddenException('Drawing is not available to this partner');
    }
    const updated = await this.repository.markOpened(id, new Date());
    if (!updated) throw new ForbiddenException('Drawing is not available');
    return updated;
  }

  async markDismissed(user: AuthenticatedRequestUser, id: string) {
    const couple = await this.coupleFor(user);
    const drawing = await this.repository.findById(id);
    if (!drawing || drawing.coupleId !== couple.id || drawing.senderUserId === user.id) {
      throw new ForbiddenException('Drawing is not available to this partner');
    }
    const updated = await this.repository.markDismissed(id, new Date());
    if (!updated) throw new ForbiddenException('Drawing is not available');
    return updated;
  }
}
