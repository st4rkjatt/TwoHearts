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
} from './app-notification.repository';
import type { AppNotificationFilter } from './app-notification.schema';
import {
  hashFcmToken,
  NOTIFICATION_DEVICE_REPOSITORY,
  NotificationDeviceRepository,
} from './notification-device.repository';
import { RegisterNotificationDeviceDto } from './notifications.dto';

type ServiceAccount = {
  type?: string;
  client_email?: string;
  private_key?: string;
  token_uri?: string;
  project_id?: string;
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
    const parsedBefore = before?.trim() ? new Date(before) : undefined;
    const validBefore =
      parsedBefore && Number.isFinite(parsedBefore.getTime()) ? parsedBefore : undefined;
    return this.appNotifications.listForUser(
      userId,
      Math.min(50, Math.max(1, limit)),
      filter,
      validBefore,
    );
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
    return { notification: result.notification, unreadCount: result.unreadCount };
  }

  async markAllNotificationsRead(userId: string) {
    return this.appNotifications.markAllRead(userId, new Date());
  }

  async markDrawingNotificationRead(userId: string, drawingId: string) {
    return this.appNotifications.markReadByEntity(userId, 'drawing', drawingId, new Date());
  }

  async deleteDrawingNotifications(drawingId: string) {
    return this.appNotifications.deleteByEntity('drawing', drawingId);
  }

  /** A message, a love note and the reactions to it all quote its words. */
  async deleteMessageNotifications(messageIds: string[]) {
    return this.appNotifications.deleteByEntities(['chat', 'love-note', 'reaction'], messageIds);
  }

  async updateMessageNotification(messageId: string, content: string) {
    await this.appNotifications.setBodyByEntity(
      ['chat', 'love-note'],
      messageId,
      formatSnippet(content, 90),
    );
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
      targetRoute: '/chat',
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
      targetRoute: '/chat',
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
      targetParams: { kind: 'invite_request' },
      entityId: params.coupleId,
      dedupeKey: `invite-req:${params.coupleId}:${params.actorUserId}:${params.matchCode}`,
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
      hug: 'Open TwoHearts to feel the warmth.',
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
    await this.devices.register({
      ...input,
      userId,
      wallpaperOptIn: input.wallpaperOptIn === true,
    });
    return { registered: true };
  }

  async revokeDeviceInstallation(installationId: string, token: string) {
    await this.devices.removeInstallationWithToken(installationId, token);
  }

  async sendDrawing(recipientUserId: string, drawing: StoredDrawing): Promise<boolean> {
    const data = {
      kind: 'drawing-saved',
      drawingId: drawing.id,
      title: drawing.title.slice(0, 80),
      preview: this.compactPreview(drawing.strokes),
    };
    return this.sendFcmDataPayload(recipientUserId, data, () => ({
      kind: data.kind,
      drawingId: drawing.id,
      title: data.title,
      recipientId: recipientUserId,
      coupleId: drawing.coupleId,
      createdAt: String(drawing.createdAt.getTime()),
      ink: encodeWallpaperInk(drawing.strokes),
    }));
  }

  async sendMoodCard(
    recipientUserId: string,
    payload: {
      eventId: string;
      senderName: string;
      avatarLook?: string;
      mood: string;
      pose: string;
      message: string;
      actionType?: string;
    },
  ): Promise<boolean> {
    return this.sendFcmDataPayload(recipientUserId, {
      kind: 'mood-card',
      eventId: payload.eventId.slice(0, 80),
      senderName: payload.senderName.slice(0, 80),
      ...(payload.avatarLook ? { avatarLook: payload.avatarLook } : {}),
      mood: payload.mood.slice(0, 32),
      pose: payload.pose.slice(0, 48),
      message: payload.message.slice(0, 140),
      actionType: (payload.actionType ?? 'mood').slice(0, 32),
    });
  }

  private async sendFcmDataPayload(
    recipientUserId: string,
    data: Record<string, string>,
    makeWallpaperData?: () => Record<string, string>,
  ): Promise<boolean> {
    const devices = await this.devices.listForUser(recipientUserId);
    const optedIn = devices.filter(
      (device) =>
        device.overlayOptIn ||
        device.notificationOptIn ||
        (makeWallpaperData && device.wallpaperOptIn),
    );
    if (!optedIn.length) return false;

    const projectId = await this.projectId();
    const accessToken = await this.getAccessToken();
    if (!projectId || !accessToken) {
      this.logger.warn('FCM is not configured; payload remains pending for in-app sync');
      return false;
    }

    let accepted = false;
    let wallpaperData: Record<string, string> | undefined;
    for (const device of optedIn) {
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
            body: JSON.stringify({
              message: {
                token: device.token,
                data:
                  device.wallpaperOptIn && makeWallpaperData
                    ? (wallpaperData ??= makeWallpaperData())
                    : data,
                android: {
                  priority:
                    device.notificationOptIn && device.notificationsEnabled ? 'HIGH' : 'NORMAL',
                  ttl: '3600s',
                },
              },
            }),
          },
        );
      } catch {
        this.logger.warn('FCM transport failed; payload remains pending for in-app sync');
        continue;
      }
      const result = (await response.json().catch(() => ({}))) as {
        name?: string;
        error?: { status?: string };
      };
      if (response.ok && typeof result.name === 'string') {
        accepted = true;
      } else {
        if (
          result.error?.status === 'UNREGISTERED' ||
          result.error?.status === 'INVALID_ARGUMENT'
        ) {
          await this.devices.removeInstallationById(device.installationId);
        }
        this.logger.warn(`FCM rejected an event (${response.status})`);
      }
    }
    return accepted;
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
