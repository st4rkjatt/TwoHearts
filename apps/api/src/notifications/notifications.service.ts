import { ForbiddenException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { createSign } from 'node:crypto';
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

  async listInbox(userId: string, limit = 30, filter: AppNotificationFilter = 'all') {
    return this.appNotifications.listForUser(userId, Math.min(50, Math.max(1, limit)), filter);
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
      dedupeKey: `pairing:${params.coupleId}`,
    });
    const unreadCount = await this.appNotifications.countUnread(params.recipientUserId);
    return { ...result, unreadCount };
  }

  async registerDevice(userId: string, input: RegisterNotificationDeviceDto) {
    if (!input.overlayOptIn && !input.notificationOptIn) {
      await this.devices.removeInstallation(userId, input.installationId);
      return { registered: false };
    }
    await this.devices.register({ ...input, userId });
    return { registered: true };
  }

  async revokeDeviceInstallation(installationId: string, token: string) {
    await this.devices.removeInstallationWithToken(installationId, token);
  }

  async sendDrawing(recipientUserId: string, drawing: StoredDrawing): Promise<boolean> {
    const devices = await this.devices.listForUser(recipientUserId);
    const optedIn = devices.filter((device) => device.overlayOptIn || device.notificationOptIn);
    if (!optedIn.length) return false;

    const projectId = await this.projectId();
    const accessToken = await this.getAccessToken();
    if (!projectId || !accessToken) {
      this.logger.warn('FCM is not configured; drawing remains pending for in-app sync');
      return false;
    }

    const data = {
      kind: 'drawing-saved',
      drawingId: drawing.id,
      title: drawing.title.slice(0, 80),
      preview: this.compactPreview(drawing.strokes),
    };
    let accepted = false;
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
                data,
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
        this.logger.warn('FCM transport failed; drawing remains pending for in-app sync');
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
        this.logger.warn(`FCM rejected a drawing event (${response.status})`);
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
