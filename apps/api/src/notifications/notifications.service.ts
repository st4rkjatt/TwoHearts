import { encodeWallpaperInk } from './wallpaper-ink';
import {
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { createSign, randomUUID, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { StoredDrawing } from '../drawings/drawings.repository';
import { UsersService } from '../users/users.service';
import {
  APP_NOTIFICATIONS_REPOSITORY,
  AppNotificationsRepository,
  InMemoryAppNotificationsRepository,
  type StoredAppNotification,
} from './app-notification.repository';
import type { AppNotificationFilter, TeamKind } from './app-notification.schema';
import {
  hashFcmToken,
  NOTIFICATION_DEVICE_REPOSITORY,
  NotificationDeviceRepository,
} from './notification-device.repository';
import { RegisterNotificationDeviceDto } from './notifications.dto';
import {
  ALERT_WORDS,
  type AlertKind,
  type AlertType,
  CARD_MOOD,
  CARD_SENDER,
  cardKind,
  cardWords,
  chatTag,
  connectedTag,
  DRAWING_TITLE,
  inviteTag,
  isTimeZone,
  mayRing,
  reactionAlertId,
} from './push-alerts';

type ServiceAccount = {
  type?: string;
  client_email?: string;
  private_key?: string;
  token_uri?: string;
  project_id?: string;
};

/** Google normally answers in well under a second. Nobody's request should wait longer than this. */
const FCM_TIMEOUT_MS = 8000;
const HOUR_SECONDS = 60 * 60;
/** Stands where a couple and a person stand in every other line of the inbox. */
const TEAM = 'feelmii';

type PushOptions = {
  kind?: AlertKind;
  ttlSeconds?: number;
  /** Nothing to ring for: may wait until the phone wakes by itself. */
  background?: boolean;
  /** Sent in place of the usual data to a phone that shows the drawing as its wallpaper. */
  wallpaper?: () => Record<string, string>;
};

function encode(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function formatSnippet(raw: string, maxLength = 90): string {
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 1).trimEnd()}…`;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private cachedCredentials?: ServiceAccount;
  private cachedAccessToken?: { token: string; expiresAt: number };
  private tokenRequest?: Promise<string | undefined>;
  private readonly appNotifications: AppNotificationsRepository;

  constructor(
    @Inject(NOTIFICATION_DEVICE_REPOSITORY)
    private readonly devices: NotificationDeviceRepository,
    @Optional()
    @Inject(APP_NOTIFICATIONS_REPOSITORY)
    appNotifications?: AppNotificationsRepository,
    @Optional()
    @Inject(forwardRef(() => UsersService))
    private readonly usersService?: UsersService,
  ) {
    this.appNotifications = appNotifications ?? new InMemoryAppNotificationsRepository();
  }

  private async actorLabel(actorUserId: string): Promise<string> {
    if (!this.usersService) return 'Your partner';
    try {
      const actor = await this.usersService.findById(actorUserId);
      return actor.displayName?.trim() || 'Your partner';
    } catch {
      return 'Your partner';
    }
  }

  async listInbox(
    userId: string,
    limit = 30,
    filter: AppNotificationFilter = 'all',
    before?: string,
  ) {
    const parsedBefore = typeof before === 'string' && before.trim() ? new Date(before) : undefined;
    const validBefore =
      parsedBefore && Number.isFinite(parsedBefore.getTime()) ? parsedBefore : undefined;
    return this.appNotifications.listForUser(
      userId,
      Math.min(50, Math.max(1, limit)),
      filter,
      validBefore,
    );
  }

  /** Requests nobody answered in time have nothing left to do either. */
  private async settleExpired(userId: string, rows: StoredAppNotification[]): Promise<boolean> {
    const expired = rows.filter(
      ({ targetParams }) =>
        targetParams.kind === 'invite_request' &&
        targetParams.expiresAt !== undefined &&
        Date.parse(targetParams.expiresAt) <= Date.now(),
    );
    for (const { entityId } of expired) if (entityId) await this.settleInvite(userId, entityId);
    return expired.length > 0;
  }

  /** As listInbox, with the chat as one row for what is unread and one for what was read. */
  async listGroupedInbox(
    userId: string,
    limit = 30,
    filter: AppNotificationFilter = 'all',
    before?: string,
  ) {
    const size = Math.min(50, Math.max(1, limit));
    const cursor = typeof before === 'string' && before.trim() ? new Date(before) : undefined;
    const until = cursor && Number.isFinite(cursor.getTime()) ? cursor : undefined;
    let others = await this.appNotifications.listOthers(userId, size + 1, filter, until);
    if (await this.settleExpired(userId, others))
      others = await this.appNotifications.listOthers(userId, size + 1, filter, until);
    const [groups, unreadCount] = await Promise.all([
      this.appNotifications.chatGroups(userId, filter),
      this.appNotifications.countUnread(userId),
    ]);
    const chat = await Promise.all(
      groups
        .filter(({ newest }) => !until || newest.createdAt.getTime() < until.getTime())
        .map(async ({ newest, count }) => ({
          ...newest,
          count,
          ...(count > 1
            ? {
                title: `${await this.actorLabel(newest.actorUserId)} sent ${count} messages`,
                body: 'Open Talk to read them',
              }
            : {}),
        })),
    );
    const rows = [...others, ...chat].sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
    );
    const notifications = rows.slice(0, size);
    const nextCursor =
      rows.length > size ? notifications.at(-1)?.createdAt.toISOString() : undefined;
    return { notifications, unreadCount, ...(nextCursor ? { nextCursor } : {}) };
  }

  async markChatGroupRead(userId: string, coupleId: string, upTo: string) {
    const unreadCount = await this.appNotifications.markChatRead(
      userId,
      { coupleId, upTo: new Date(upTo), read: false },
      new Date(),
    );
    // A message that came since has an alert of its own; that one stays.
    if (!(await this.appNotifications.unreadEntities(userId, coupleId, ['chat'])).length)
      void this.withdrawPush(userId, { tags: [chatTag(coupleId)] }).catch(() => undefined);
    return { unreadCount };
  }

  async deleteChatGroup(userId: string, coupleId: string, upTo: string, read: boolean) {
    const unreadCount = await this.appNotifications.deleteChat(userId, {
      coupleId,
      upTo: new Date(upTo),
      read,
    });
    return { deleted: true, unreadCount };
  }

  /** The messages the inbox still counts as unread, for Talk to say which of them were read. */
  async unreadMessageIds(userId: string, coupleId: string): Promise<string[]> {
    return this.appNotifications.unreadEntities(userId, coupleId, ['chat', 'reaction']);
  }

  /** Read in Talk itself: gone from the badge and off every phone of theirs. */
  async markMessagesRead(userId: string, messageIds: string[]): Promise<number> {
    const unreadCount = await this.appNotifications.markReadByEntities(
      userId,
      ['chat', 'reaction'],
      messageIds,
      new Date(),
    );
    void this.withdrawPush(userId, {
      ids: messageIds.flatMap((id) => [id, reactionAlertId(id)]),
    }).catch(() => undefined);
    return unreadCount;
  }

  async deleteNotification(userId: string, id: string) {
    const result = await this.appNotifications.deleteById(userId, id);
    if (!result.deleted) {
      throw new ForbiddenException('Notification is not available');
    }
    return { deleted: true, id, unreadCount: result.unreadCount };
  }

  async clearReadNotifications(userId: string) {
    return this.appNotifications.deleteRead(userId);
  }

  async unreadCount(userId: string) {
    return this.appNotifications.countUnread(userId);
  }

  async markNotificationRead(userId: string, id: string) {
    const result = await this.appNotifications.markRead(userId, id, new Date());
    if (!result.notification) {
      throw new ForbiddenException('Notification is not available');
    }
    const { entityId, kind } = result.notification;
    if (entityId)
      void this.withdrawPush(userId, {
        ids: [kind === 'reaction' ? reactionAlertId(entityId) : entityId],
      }).catch(() => undefined);
    return { notification: result.notification, unreadCount: result.unreadCount };
  }

  async markAllNotificationsRead(userId: string) {
    return this.appNotifications.markAllRead(userId, new Date());
  }

  async markDrawingNotificationRead(userId: string, drawingId: string) {
    void this.withdrawPush(userId, { ids: [drawingId] }).catch(() => undefined);
    return this.appNotifications.markReadByEntity(userId, 'drawing', drawingId, new Date());
  }

  async deleteDrawingNotifications(drawingId: string) {
    const updates = await this.appNotifications.deleteByEntity('drawing', drawingId);
    for (const { userId } of updates)
      void this.withdrawPush(userId, { ids: [drawingId] }).catch(() => undefined);
    return updates;
  }

  /** A message, a love note and the reactions to it all quote its words. */
  async deleteMessageNotifications(messageIds: string[]) {
    const updates = await this.appNotifications.deleteByEntities(
      ['chat', 'love-note', 'reaction'],
      messageIds,
    );
    for (const { userId } of updates)
      void this.withdrawPush(userId, {
        ids: messageIds.flatMap((id) => [id, reactionAlertId(id)]),
      }).catch(() => undefined);
    return updates;
  }

  async updateMessageNotification(messageId: string, content: string) {
    await this.appNotifications.setBodyByEntity(
      ['chat', 'love-note'],
      messageId,
      formatSnippet(content, 90),
    );
  }

  /**
   * Something from the Feelmii team, in the inbox and on the phone. The same `id` arrives once, however
   * often it is sent.
   */
  async fromTeam(
    userId: string,
    { kind, id, title, body }: { kind: TeamKind; id: string; title: string; body: string },
  ) {
    const { notification, created } = await this.appNotifications.createIdempotent({
      userId,
      coupleId: TEAM,
      actorUserId: TEAM,
      kind,
      title,
      body,
      targetRoute: kind === 'nudge' ? '/pairing' : '/home',
      targetParams: {},
      entityId: id,
      dedupeKey: `${kind}:${id}`,
    });
    if (!created) return undefined;
    return { notification, unreadCount: await this.appNotifications.countUnread(userId) };
  }

  /** The push says that there is something, never what: a warning is nobody else's business. */
  async ringFromTeam(userId: string, kind: TeamKind, id: string): Promise<boolean> {
    return this.sendAlertPush(userId, kind, {
      alertId: `${kind}:${id}`,
      coupleId: '',
      route: kind === 'nudge' ? '/pairing' : '/notifications',
      tag: `team:${kind}`,
    });
  }

  async takeBackFromTeam(kind: TeamKind, id: string): Promise<void> {
    await this.appNotifications.takeBack(kind, id);
  }

  /** Warnings not read yet, the oldest first: the app shows them before anything else. */
  async unreadWarnings(userId: string) {
    return (await this.appNotifications.unreadOfKind(userId, 'warning')).reverse();
  }

  async notifyDrawingSaved(params: {
    recipientUserId: string;
    actorUserId: string;
    coupleId: string;
    drawingId: string;
    title: string;
  }) {
    const actorName = await this.actorLabel(params.actorUserId);
    const snippet = formatSnippet(params.title, 80) || 'A little sketch';
    const result = await this.appNotifications.createIdempotent({
      userId: params.recipientUserId,
      coupleId: params.coupleId,
      actorUserId: params.actorUserId,
      kind: 'drawing',
      title: `${actorName} sent a drawing`,
      body: snippet,
      targetRoute: '/drawing',
      targetParams: { drawingId: params.drawingId, source: 'notification' },
      entityId: params.drawingId,
      dedupeKey: `drawing:${params.drawingId}`,
    });
    const unreadCount = await this.appNotifications.countUnread(params.recipientUserId);
    return { ...result, unreadCount };
  }

  /** Kept with the drawings and not with the reactions in Talk, which Talk itself marks as read. */
  async notifyDrawingReaction(params: {
    recipientUserId: string;
    actorUserId: string;
    coupleId: string;
    drawingId: string;
    emoji: string;
    title: string;
  }) {
    const actorName = await this.actorLabel(params.actorUserId);
    const snippet = formatSnippet(params.title, 60);
    const result = await this.appNotifications.createIdempotent({
      userId: params.recipientUserId,
      coupleId: params.coupleId,
      actorUserId: params.actorUserId,
      kind: 'drawing',
      title: `${actorName} reacted ${params.emoji}`,
      body: snippet ? `On your drawing "${snippet}"` : 'On your drawing',
      targetRoute: '/drawing',
      targetParams: { drawingId: params.drawingId, source: 'notification' },
      entityId: params.drawingId,
      dedupeKey: `drawing-reaction:${params.drawingId}:${params.emoji}`,
    });
    const unreadCount = await this.appNotifications.countUnread(params.recipientUserId);
    return { ...result, unreadCount };
  }

  async notifyMessageSent(params: {
    recipientUserId: string;
    actorUserId: string;
    coupleId: string;
    messageId: string;
    kind: 'chat' | 'love-note';
    content: string;
  }) {
    const actorName = await this.actorLabel(params.actorUserId);
    const isLoveNote = params.kind === 'love-note';
    const snippet = formatSnippet(params.content, 90);
    const result = await this.appNotifications.createIdempotent({
      userId: params.recipientUserId,
      coupleId: params.coupleId,
      actorUserId: params.actorUserId,
      kind: isLoveNote ? 'love-note' : 'chat',
      title: isLoveNote ? `${actorName} sent a love note` : `${actorName} sent a message`,
      body: snippet || (isLoveNote ? 'Open Love Notes to read it' : 'Open Chat to read it'),
      targetRoute: isLoveNote ? '/chat' : '/talk',
      targetParams: { kind: params.kind, messageId: params.messageId },
      entityId: params.messageId,
      dedupeKey: `message:${params.messageId}`,
    });
    const unreadCount = await this.appNotifications.countUnread(params.recipientUserId);
    return { ...result, unreadCount };
  }

  async notifyMessageReaction(params: {
    recipientUserId: string;
    actorUserId: string;
    coupleId: string;
    messageId: string;
    emoji: string;
    messageContent: string;
  }) {
    const actorName = await this.actorLabel(params.actorUserId);
    const snippet = formatSnippet(params.messageContent, 60);
    const result = await this.appNotifications.createIdempotent({
      userId: params.recipientUserId,
      coupleId: params.coupleId,
      actorUserId: params.actorUserId,
      kind: 'reaction',
      title: `${actorName} reacted ${params.emoji}`,
      body: snippet ? `On "${snippet}"` : 'Open Chat to view reaction',
      targetRoute: '/talk',
      targetParams: { kind: 'chat', messageId: params.messageId },
      entityId: params.messageId,
      dedupeKey: `reaction:${params.messageId}:${params.actorUserId}:${params.emoji}`,
    });
    const unreadCount = await this.appNotifications.countUnread(params.recipientUserId);
    return { ...result, unreadCount };
  }

  async notifyPartnerConnected(params: {
    recipientUserId: string;
    actorUserId: string;
    coupleId: string;
  }) {
    const actorName = await this.actorLabel(params.actorUserId);
    const result = await this.appNotifications.createIdempotent({
      userId: params.recipientUserId,
      coupleId: params.coupleId,
      actorUserId: params.actorUserId,
      kind: 'pairing',
      title: `${actorName} connected with you`,
      body: 'Your private space for two is ready.',
      targetRoute: '/home',
      targetParams: {},
      entityId: params.coupleId,
      dedupeKey: `pairing:${params.coupleId}:${params.recipientUserId}`,
    });
    const unreadCount = await this.appNotifications.countUnread(params.recipientUserId);
    return { ...result, unreadCount };
  }

  async notifyInviteRequest(params: {
    recipientUserId: string;
    actorUserId: string;
    coupleId: string;
    matchCode: string;
    matchEmoji: string;
    requestedAt?: Date;
    expiresAt?: Date;
  }) {
    const actorName = await this.actorLabel(params.actorUserId);
    const body = `Confirm match code ${params.matchCode} ${params.matchEmoji} to approve.`;
    const result = await this.appNotifications.createIdempotent({
      userId: params.recipientUserId,
      coupleId: params.coupleId,
      actorUserId: params.actorUserId,
      kind: 'pairing',
      title: `${actorName} wants to connect`,
      body,
      targetRoute: '/pairing',
      targetParams: {
        kind: 'invite_request',
        ...(params.expiresAt ? { expiresAt: params.expiresAt.toISOString() } : {}),
      },
      entityId: params.coupleId,
      // Their match code never changes, so a second request after a withdrawn one needs its time.
      dedupeKey: `invite-req:${params.coupleId}:${params.actorUserId}:${params.requestedAt?.getTime() ?? params.matchCode}`,
    });
    const unreadCount = await this.appNotifications.countUnread(params.recipientUserId);
    return { ...result, unreadCount, actorName, body };
  }

  async notifyMoodUpdate(params: {
    recipientUserId: string;
    actorUserId: string;
    coupleId: string;
    mood: string;
    message?: string;
  }) {
    const actorName = await this.actorLabel(params.actorUserId);
    const eventId = randomUUID();
    const body =
      formatSnippet(params.message ?? '', 90) ||
      (params.mood === 'missing'
        ? `${actorName} is missing you`
        : `${actorName} is feeling ${params.mood}`);
    const result = await this.appNotifications.createIdempotent({
      userId: params.recipientUserId,
      coupleId: params.coupleId,
      actorUserId: params.actorUserId,
      kind: 'mood',
      title: `${actorName} feels ${params.mood}`,
      body,
      targetRoute: '/home',
      targetParams: { mood: params.mood },
      entityId: eventId,
      dedupeKey: `mood:${params.actorUserId}:${eventId}`,
    });
    const unreadCount = await this.appNotifications.countUnread(params.recipientUserId);
    return { ...result, unreadCount, actorName, eventId, body };
  }

  async notifyCoupleInteraction(params: {
    recipientUserId: string;
    actorUserId: string;
    coupleId: string;
    interactionKind: 'flower' | 'hug' | 'makeup';
    message?: string;
  }) {
    const actorName = await this.actorLabel(params.actorUserId);
    const eventId = randomUUID();
    const titles: Record<'flower' | 'hug' | 'makeup', string> = {
      flower: `${actorName} sent you a rose`,
      hug: `${actorName} sent you a warm hug`,
      makeup: `${actorName} offered a peace coffee`,
    };
    const defaultBodies: Record<'flower' | 'hug' | 'makeup', string> = {
      flower: 'Open your Living Room to see it bloom.',
      hug: 'Open Feelmii to feel the warmth.',
      makeup: 'The storm cleared to a sunset.',
    };
    const body = formatSnippet(params.message ?? '', 90) || defaultBodies[params.interactionKind];
    const result = await this.appNotifications.createIdempotent({
      userId: params.recipientUserId,
      coupleId: params.coupleId,
      actorUserId: params.actorUserId,
      kind: 'interaction',
      title: titles[params.interactionKind],
      body,
      targetRoute: '/home',
      targetParams: { interaction: params.interactionKind },
      entityId: eventId,
      dedupeKey: `interaction:${params.interactionKind}:${eventId}`,
    });
    const unreadCount = await this.appNotifications.countUnread(params.recipientUserId);
    return { ...result, unreadCount, actorName, eventId, body };
  }

  /** A gift (a rose, tea, a cake) that waits in Talk. Told once per gift, however often the phone asks. */
  async notifyRose(params: {
    recipientUserId: string;
    actorUserId: string;
    coupleId: string;
    flowerId: string;
    /** "a rose", "tea". */
    what?: string;
  }) {
    const actorName = await this.actorLabel(params.actorUserId);
    const body = 'It is waiting in your room in Talk.';
    const result = await this.appNotifications.createIdempotent({
      userId: params.recipientUserId,
      coupleId: params.coupleId,
      actorUserId: params.actorUserId,
      kind: 'interaction',
      title: `${actorName} sent you ${params.what ?? 'a rose'}`,
      body,
      // An app without Talk opens Home; a newer one sees the interaction and opens Talk.
      targetRoute: '/home',
      targetParams: { interaction: 'rose' },
      entityId: params.flowerId,
      dedupeKey: `rose:${params.flowerId}`,
    });
    const unreadCount = await this.appNotifications.countUnread(params.recipientUserId);
    return { ...result, unreadCount, actorName, body };
  }

  async markRoseNotificationRead(userId: string, flowerId: string) {
    void this.withdrawPush(userId, { ids: [flowerId] }).catch(() => undefined);
    return this.appNotifications.markReadByEntity(userId, 'interaction', flowerId, new Date());
  }

  /** Someone knocked on a door in Talk while its owner was not there (T5.7). */
  async notifyKnock(params: {
    recipientUserId: string;
    actorUserId: string;
    coupleId: string;
    visitId: string;
  }) {
    const actorName = await this.actorLabel(params.actorUserId);
    const body = 'Open Talk to see if they are still at your door.';
    const result = await this.appNotifications.createIdempotent({
      userId: params.recipientUserId,
      coupleId: params.coupleId,
      actorUserId: params.actorUserId,
      kind: 'interaction',
      title: `${actorName} knocked while you were away`,
      body,
      // As for a rose: an app without Talk opens Home, a newer one opens Talk.
      targetRoute: '/home',
      targetParams: { interaction: 'knock' },
      entityId: params.visitId,
      dedupeKey: `knock:${params.visitId}`,
    });
    const unreadCount = await this.appNotifications.countUnread(params.recipientUserId);
    return { ...result, unreadCount, actorName, body };
  }

  async markKnockNotificationRead(userId: string, visitId: string) {
    void this.withdrawPush(userId, { ids: [visitId] }).catch(() => undefined);
    return this.appNotifications.markReadByEntity(userId, 'interaction', visitId, new Date());
  }

  async verifyOverlayActionDevice(installationId: string, secret: string): Promise<string | null> {
    const device = await this.devices.findByInstallationId(installationId);
    if (!device?.overlayActionSecretHash) return null;
    const expected = Buffer.from(device.overlayActionSecretHash, 'hex');
    const provided = Buffer.from(hashFcmToken(secret), 'hex');
    if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
      return null;
    }
    return device.userId;
  }

  async registerDevice(userId: string, input: RegisterNotificationDeviceDto) {
    if (!input.overlayOptIn && !input.notificationOptIn && !input.wallpaperOptIn) {
      await this.devices.removeInstallation(userId, input.installationId);
      return { registered: false };
    }
    const { mutedKinds, quietFrom, quietTo, timeZone, ...device } = input;
    await this.devices.register({
      ...device,
      userId,
      wallpaperOptIn: input.wallpaperOptIn === true,
      // An older app says nothing about these; it then rings for everything, as it always did.
      choices: {
        ...(mutedKinds?.length ? { mutedKinds: [...new Set(mutedKinds)] } : {}),
        ...(quietFrom !== undefined && quietTo !== undefined ? { quietFrom, quietTo } : {}),
        ...(timeZone && isTimeZone(timeZone) ? { timeZone } : {}),
      },
    });
    return { registered: true };
  }

  /** Signed out everywhere: none of their phones hears anything until it signs in again. */
  async forgetDevices(userId: string): Promise<void> {
    await this.withdrawPush(userId, { everything: true }).catch(() => undefined);
    await this.devices.removeForUser(userId);
  }

  async revokeDeviceInstallation(installationId: string, token: string, userId?: string) {
    await this.devices.removeInstallationWithToken(installationId, token, userId);
  }

  async sendDrawing(recipientUserId: string, drawing: StoredDrawing): Promise<boolean> {
    const data = {
      kind: 'drawing-saved',
      drawingId: drawing.id,
      title: DRAWING_TITLE,
      recipientId: recipientUserId,
      coupleId: drawing.coupleId,
    };
    // Only inside the app: the phone hears that there is one, and gets no line of it.
    if (drawing.appOnly)
      return this.sendFcmDataPayload(recipientUserId, data, { kind: 'drawings' });
    return this.sendFcmDataPayload(
      recipientUserId,
      { ...data, preview: this.compactPreview(drawing.strokes) },
      {
        kind: 'drawings',
        wallpaper: () => ({
          ...data,
          createdAt: String(drawing.createdAt.getTime()),
          ...encodeWallpaperInk(drawing.strokes),
        }),
      },
    );
  }

  /** A feeling, a gift or a knock. What it is about stays on the server: see push-alerts.ts. */
  async sendMoodCard(
    recipientUserId: string,
    payload: { eventId: string; coupleId?: string; actionType?: string },
  ): Promise<boolean> {
    const actionType = (payload.actionType ?? 'mood').slice(0, 32);
    return this.sendFcmDataPayload(
      recipientUserId,
      {
        kind: 'mood-card',
        recipientId: recipientUserId,
        ...(payload.coupleId ? { coupleId: payload.coupleId } : {}),
        eventId: payload.eventId.slice(0, 80),
        senderName: CARD_SENDER,
        mood: CARD_MOOD,
        pose: 'HappyMakeUp',
        message: cardWords(actionType),
        actionType,
      },
      { kind: cardKind(actionType) },
    );
  }

  /** Rings the phone for something the inbox already holds. */
  async sendAlertPush(
    recipientUserId: string,
    type: AlertType,
    alert: {
      /** Names this very event: a phone that gets it twice rings once. */
      alertId: string;
      coupleId: string;
      route: string;
      tag: string;
      /** After this there is nothing left to answer. */
      expiresAt?: Date;
    },
  ): Promise<boolean> {
    const { kind, channel, title, body, ttlSeconds } = ALERT_WORDS[type];
    const left = alert.expiresAt
      ? Math.floor((alert.expiresAt.getTime() - Date.now()) / 1000)
      : ttlSeconds;
    if (left <= 0) return false;
    return this.sendFcmDataPayload(
      recipientUserId,
      {
        kind: 'app-alert',
        type,
        recipientId: recipientUserId,
        coupleId: alert.coupleId,
        alertId: alert.alertId.slice(0, 80),
        channel,
        title,
        body,
        route: alert.route.slice(0, 160),
        tag: alert.tag.slice(0, 80),
        ...(alert.expiresAt ? { expiresAt: String(alert.expiresAt.getTime()) } : {}),
      },
      { kind, ttlSeconds: Math.min(left, ttlSeconds) },
    );
  }

  /**
   * Takes notifications off the phone again. `ids` only where that very event is still the one
   * shown, so a newer message under the same tag stays; `tags` whatever is shown there; `coupleId`
   * everything about that couple.
   */
  async withdrawPush(
    recipientUserId: string,
    what: { ids?: string[]; tags?: string[]; coupleId?: string; everything?: boolean },
  ): Promise<boolean> {
    const clean = (values: string[] = []) =>
      [...new Set(values.map((value) => value.trim()).filter(Boolean))].slice(-40);
    const ids = clean(what.ids);
    const tags = clean(what.tags);
    if (!ids.length && !tags.length && !what.coupleId && !what.everything) return false;
    return this.sendFcmDataPayload(
      recipientUserId,
      {
        kind: 'notification-cancel',
        recipientId: recipientUserId,
        ids: JSON.stringify(ids),
        tags: JSON.stringify(tags),
        ...(what.coupleId ? { coupleId: what.coupleId } : {}),
        ...(what.everything ? { everything: '1' } : {}),
      },
      { background: true, ttlSeconds: 24 * HOUR_SECONDS },
    );
  }

  /** A request to connect was answered, taken back or ran out: nothing is left to decide. */
  async settleInvite(ownerUserId: string, coupleId: string): Promise<{ unreadCount: number }> {
    const unreadCount = await this.appNotifications.settleInvite(ownerUserId, coupleId, new Date());
    void this.withdrawPush(ownerUserId, { tags: [inviteTag(coupleId)] }).catch(() => undefined);
    return { unreadCount };
  }

  async alertConnected(recipientUserId: string, coupleId: string): Promise<boolean> {
    return this.sendAlertPush(recipientUserId, 'connected', {
      alertId: `connected:${coupleId}`,
      coupleId,
      route: '/home',
      tag: connectedTag(coupleId),
    });
  }

  async alertInviteRequest(
    ownerUserId: string,
    coupleId: string,
    requestedAt: Date,
    expiresAt?: Date,
  ): Promise<boolean> {
    return this.sendAlertPush(ownerUserId, 'invite-request', {
      alertId: `invite:${coupleId}:${requestedAt.getTime()}`,
      coupleId,
      route: '/pairing',
      tag: inviteTag(coupleId),
      expiresAt,
    });
  }

  private async sendFcmDataPayload(
    recipientUserId: string,
    data: Record<string, string>,
    { kind, ttlSeconds = HOUR_SECONDS, background, wallpaper }: PushOptions = {},
  ): Promise<boolean> {
    const now = new Date();
    const targets = (await this.devices.listForUser(recipientUserId)).flatMap((device) => {
      const asWallpaper = Boolean(wallpaper && device.wallpaperOptIn);
      const rings =
        (device.overlayOptIn || device.notificationOptIn) &&
        (!kind || mayRing(device.choices ?? {}, kind, now));
      // The wallpaper still changes at night; it only does not ring.
      return rings || asWallpaper ? [{ device, asWallpaper, rings }] : [];
    });
    if (!targets.length) return false;

    const projectId = await this.projectId();
    const accessToken = await this.getAccessToken();
    if (!projectId || !accessToken) {
      this.logger.warn('FCM is not configured; payload remains pending for in-app sync');
      return false;
    }

    let wallpaperData: Record<string, string> | undefined;
    const sent = await Promise.all(
      targets.map(async ({ device, asWallpaper, rings }) => {
        const body = asWallpaper && wallpaper ? (wallpaperData ??= wallpaper()) : data;
        let response: Response;
        try {
          response = await fetch(
            `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/messages:send`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
              },
              signal: AbortSignal.timeout(FCM_TIMEOUT_MS),
              body: JSON.stringify({
                message: {
                  token: device.token,
                  data: rings ? body : { ...body, silent: '1' },
                  android: {
                    priority:
                      rings &&
                      !background &&
                      device.notificationOptIn &&
                      device.notificationsEnabled
                        ? 'HIGH'
                        : 'NORMAL',
                    ttl: `${ttlSeconds}s`,
                  },
                },
              }),
            },
          );
        } catch {
          this.logger.warn('FCM transport failed; payload remains pending for in-app sync');
          return false;
        }
        const result = (await response.json().catch(() => ({}))) as {
          name?: string;
          error?: { status?: string; details?: Array<{ errorCode?: string }> };
        };
        if (response.ok && typeof result.name === 'string') return true;
        // Only this answer means that the app is gone. A bad request is our fault, not the phone's.
        if (
          result.error?.status === 'UNREGISTERED' ||
          result.error?.details?.some((detail) => detail.errorCode === 'UNREGISTERED')
        ) {
          await this.devices.removeInstallationById(device.installationId);
        }
        this.logger.warn(`FCM rejected an event (${response.status})`);
        return false;
      }),
    );
    return sent.some(Boolean);
  }

  compactPreview(strokes: Array<Record<string, unknown>>): string {
    const maxBytes = 2800;
    const sampled: Array<{
      color: string;
      width: number;
      points: Array<{ x: number; y: number }>;
    }> = [];
    for (const stroke of strokes.slice(0, 10)) {
      const rawPoints = Array.isArray(stroke.points) ? stroke.points : [];
      const cleanPoints = rawPoints.flatMap((raw) => {
        if (!raw || typeof raw !== 'object') return [];
        const point = raw as Record<string, unknown>;
        if (typeof point.x !== 'number' || typeof point.y !== 'number') return [];
        if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return [];
        return [
          {
            x: Math.round(Math.min(1, Math.max(0, point.x)) * 1000) / 1000,
            y: Math.round(Math.min(1, Math.max(0, point.y)) * 1000) / 1000,
          },
        ];
      });
      if (!cleanPoints.length) continue;
      const maxPerStroke = 16;
      const step =
        cleanPoints.length <= maxPerStroke
          ? 1
          : Math.ceil((cleanPoints.length - 1) / (maxPerStroke - 1));
      const downsampled = cleanPoints.filter(
        (_, index) => index % step === 0 || index === cleanPoints.length - 1,
      );
      const next = {
        color: typeof stroke.color === 'string' ? stroke.color.slice(0, 16) : '#B94F73',
        width: typeof stroke.width === 'number' ? Math.min(12, Math.max(1, stroke.width)) : 3,
        points: downsampled.slice(0, maxPerStroke),
      };
      const candidate = JSON.stringify([...sampled, next]);
      if (candidate.length > maxBytes) break;
      sampled.push(next);
    }
    return JSON.stringify(sampled);
  }

  /** Whether a phone can be rung at all from this server. */
  async canRing(): Promise<boolean> {
    return Boolean(await this.projectId());
  }

  private async projectId(): Promise<string | undefined> {
    const serviceAccount = await this.serviceAccount();
    return serviceAccount?.project_id;
  }

  private async serviceAccount(): Promise<ServiceAccount | undefined> {
    if (this.cachedCredentials) return this.cachedCredentials;
    const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    if (!credentialsPath) return undefined;
    try {
      const parsed = JSON.parse(await readFile(credentialsPath, 'utf8')) as ServiceAccount;
      if (
        parsed.type !== 'service_account' ||
        !parsed.client_email ||
        !parsed.private_key ||
        !parsed.project_id
      ) {
        throw new Error('Invalid service account');
      }
      this.cachedCredentials = {
        ...parsed,
        token_uri: parsed.token_uri ?? 'https://oauth2.googleapis.com/token',
      };
      return this.cachedCredentials;
    } catch {
      this.logger.error('FCM service-account credentials could not be loaded');
      return undefined;
    }
  }

  private async getAccessToken(): Promise<string | undefined> {
    if (this.cachedAccessToken && this.cachedAccessToken.expiresAt > Date.now() + 60_000) {
      return this.cachedAccessToken.token;
    }
    if (this.tokenRequest) return this.tokenRequest;
    this.tokenRequest = this.issueAccessToken();
    try {
      return await this.tokenRequest;
    } finally {
      this.tokenRequest = undefined;
    }
  }

  private async issueAccessToken(): Promise<string | undefined> {
    const account = await this.serviceAccount();
    if (!account?.client_email || !account.private_key || !account.token_uri) return undefined;
    const now = Math.floor(Date.now() / 1000);
    const header = encode({ alg: 'RS256', typ: 'JWT' });
    const claims = encode({
      iss: account.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: account.token_uri,
      iat: now,
      exp: now + 3600,
    });
    const input = `${header}.${claims}`;
    const assertion = `${input}.${createSign('RSA-SHA256').update(input).sign(account.private_key, 'base64url')}`;
    try {
      const response = await fetch(account.token_uri, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        signal: AbortSignal.timeout(FCM_TIMEOUT_MS),
        body: new URLSearchParams({
          grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
          assertion,
        }),
      });
      const result = (await response.json().catch(() => ({}))) as {
        access_token?: string;
        expires_in?: number;
      };
      if (!response.ok || !result.access_token) {
        this.logger.error(`FCM authorization failed (${response.status})`);
        return undefined;
      }
      this.cachedAccessToken = {
        token: result.access_token,
        expiresAt: Date.now() + Math.max(60, result.expires_in ?? 3600) * 1000,
      };
      return result.access_token;
    } catch {
      this.logger.error('FCM authorization request failed');
      return undefined;
    }
  }
}
