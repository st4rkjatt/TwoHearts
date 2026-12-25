import {
  BadRequestException,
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
import {
  defaultOutfit,
  isOutfitOf,
  legacyLookFor,
  stageCharacterForLook,
  stageCharacterGroup,
} from './stage-character';
import { characterGroup } from './wardrobe';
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
    if (input.dateOfBirth && new Date(input.dateOfBirth) > new Date()) {
      throw new BadRequestException('Date of birth must be today or earlier.');
    }
    // A transformed DTO can own undefined fields. Only patch the supplied values.
    const changes = Object.fromEntries(
      Object.entries(input).filter(([, value]) => value !== undefined),
    );
    if (input.dateOfBirth === null) changes.dateOfBirth = undefined;
    // Older clients can still update age by editing the date of birth.
    if (input.dateOfBirth !== undefined && input.age === undefined) changes.age = undefined;
    if (input.avatarLook || input.sex || input.characterId || input.outfitId) {
      const current = await this.usersService.findById(currentUser.id);
      const previousGroup = current.avatarLook
        ? characterGroup(current.avatarLook)
        : current.characterId
          ? stageCharacterGroup(current.characterId)
          : undefined;
      const group = input.sex ?? current.sex ?? previousGroup;
      if (input.avatarLook && group && group !== characterGroup(input.avatarLook)) {
        throw new BadRequestException('Choose a character from your account group.');
      }
      if (input.sex && previousGroup && input.sex !== previousGroup && !input.avatarLook) {
        changes.avatarLook = undefined;
      }
      // The stage character: its outfit must exist and it must belong to the profile's group.
      // The wardrobe look follows (legacyLookFor) for what still draws looks.
      if (input.characterId || input.outfitId) {
        const characterId = input.characterId ?? current.characterId;
        if (!characterId) throw new BadRequestException('Choose a character first.');
        const switching = characterId !== current.characterId;
        const outfitId =
          input.outfitId ??
          (switching ? undefined : current.outfitId) ??
          defaultOutfit(characterId);
        if (!isOutfitOf(characterId, outfitId)) {
          throw new BadRequestException('Choose an outfit this character has.');
        }
        if (group && group !== stageCharacterGroup(characterId)) {
          throw new BadRequestException('Choose a character from your account group.');
        }
        changes.characterId = characterId;
        changes.outfitId = outfitId;
        if (!input.avatarLook) {
          changes.avatarLook = legacyLookFor(characterId, outfitId, current.avatarLook);
        }
      } else if (input.avatarLook) {
        // An older app picked a wardrobe look: the stage shows that same person.
        Object.assign(changes, stageCharacterForLook(input.avatarLook));
      } else if (
        input.sex &&
        current.characterId &&
        input.sex !== stageCharacterGroup(current.characterId)
      ) {
        // A new group no longer fits the chosen character: the app asks again.
        changes.characterId = undefined;
        changes.outfitId = undefined;
      }
    }
    const user = await this.usersService.updateById(currentUser.id, changes);
    const partnerVisibleChanged =
      'characterId' in changes ||
      'outfitId' in changes ||
      'avatarLook' in changes ||
      'livingRoomId' in changes ||
      'sex' in changes ||
      'displayName' in changes;
    if (partnerVisibleChanged && this.couplesService && this.gateway) {
      try {
        const couple = await this.couplesService.getMyCouple(currentUser);
        if (couple?.status === 'connected' && couple.partner) {
          this.gateway.broadcastPartnerProfile(couple.partner.id, {
            userId: user.id,
            displayName: user.displayName,
            ...(user.sex ? { sex: user.sex } : {}),
            ...(user.avatarLook ? { avatarLook: user.avatarLook } : {}),
            ...(user.characterId ? { characterId: user.characterId } : {}),
            ...(user.outfitId ? { outfitId: user.outfitId } : {}),
            ...(user.livingRoomId ? { livingRoomId: user.livingRoomId } : {}),
            updatedAt: user.updatedAt.toISOString(),
          });
        }
      } catch {
        // Profile save already succeeded; transient socket errors must not fail the PATCH.
      }
    }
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
              avatarLook: user.avatarLook,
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
