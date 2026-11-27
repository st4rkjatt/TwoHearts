import { Injectable, Logger } from '@nestjs/common';
import { createSign } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { StoredDrawing } from '../drawings/drawings.repository';
import {
  NOTIFICATION_DEVICE_REPOSITORY,
  NotificationDeviceRepository,
} from './notification-device.repository';
import { Inject } from '@nestjs/common';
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

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);
  private cachedCredentials?: ServiceAccount;
  private cachedAccessToken?: { token: string; expiresAt: number };
  private tokenRequest?: Promise<string | undefined>;

  constructor(
    @Inject(NOTIFICATION_DEVICE_REPOSITORY)
    private readonly devices: NotificationDeviceRepository,
  ) {}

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

  private compactPreview(strokes: Array<Record<string, unknown>>): string {
    const preview = strokes.slice(0, 4).map((stroke) => {
      const points = Array.isArray(stroke.points) ? stroke.points : [];
      return {
        color: typeof stroke.color === 'string' ? stroke.color.slice(0, 16) : '#B94F73',
        width: typeof stroke.width === 'number' ? Math.min(12, Math.max(1, stroke.width)) : 3,
        points: points.slice(0, 18).flatMap((raw) => {
          if (!raw || typeof raw !== 'object') return [];
          const point = raw as Record<string, unknown>;
          if (typeof point.x !== 'number' || typeof point.y !== 'number') return [];
          return [{ x: Math.min(1, Math.max(0, point.x)), y: Math.min(1, Math.max(0, point.y)) }];
        }),
      };
    });
    return JSON.stringify(preview).slice(0, 2800);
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
