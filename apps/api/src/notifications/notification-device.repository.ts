import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash, randomUUID } from 'node:crypto';
import { Model } from 'mongoose';

import { NotificationDevice, NotificationDeviceDocument } from './notification-device.schema';
import type { AlertChoices } from './push-alerts';

export const NOTIFICATION_DEVICE_REPOSITORY = Symbol('NOTIFICATION_DEVICE_REPOSITORY');

export type StoredNotificationDevice = {
  id: string;
  userId: string;
  token: string;
  tokenHash: string;
  installationId: string;
  overlayOptIn: boolean;
  notificationOptIn: boolean;
  wallpaperOptIn?: boolean;
  notificationsEnabled: boolean;
  choices?: AlertChoices;
  overlayActionSecretHash?: string;
};

export type RegisterNotificationDevice = Omit<
  StoredNotificationDevice,
  'id' | 'tokenHash' | 'overlayActionSecretHash'
> & {
  overlayActionSecret?: string;
};

export function hashFcmToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface NotificationDeviceRepository {
  register(input: RegisterNotificationDevice): Promise<StoredNotificationDevice>;
  findByInstallationId(installationId: string): Promise<StoredNotificationDevice | undefined>;
  listForUser(userId: string): Promise<StoredNotificationDevice[]>;
  removeInstallation(userId: string, installationId: string): Promise<void>;
  removeInstallationWithToken(
    installationId: string,
    token: string,
    userId?: string,
  ): Promise<void>;
  removeInstallationById(installationId: string): Promise<void>;
  removeForUser(userId: string): Promise<void>;
}

function toStored(value: NotificationDevice | Record<string, unknown>): StoredNotificationDevice {
  const raw = value as NotificationDeviceDocument & Record<string, unknown>;
  return {
    id: raw._id?.toString() ?? String(raw.id),
    userId: String(raw.userId),
    token: String(raw.token),
    tokenHash: String(raw.tokenHash),
    installationId: String(raw.installationId),
    overlayOptIn: raw.overlayOptIn === true,
    notificationOptIn: raw.notificationOptIn === true,
    wallpaperOptIn: raw.wallpaperOptIn === true,
    notificationsEnabled: raw.notificationsEnabled === true,
    ...(raw.choices ? { choices: raw.choices as AlertChoices } : {}),
    ...(typeof raw.overlayActionSecretHash === 'string' && raw.overlayActionSecretHash
      ? { overlayActionSecretHash: raw.overlayActionSecretHash }
      : {}),
  };
}

@Injectable()
export class InMemoryNotificationDeviceRepository implements NotificationDeviceRepository {
  private readonly devices = new Map<string, StoredNotificationDevice>();

  async register(input: RegisterNotificationDevice) {
    const tokenHash = hashFcmToken(input.token);
    const { overlayActionSecret, ...rest } = input;
    const current = [...this.devices.values()].find(
      (item) => item.installationId === input.installationId || item.tokenHash === tokenHash,
    );
    const overlayActionSecretHash = overlayActionSecret
      ? hashFcmToken(overlayActionSecret)
      : current?.overlayActionSecretHash;
    const device: StoredNotificationDevice = {
      id: current?.id ?? randomUUID(),
      ...rest,
      tokenHash,
      ...(overlayActionSecretHash ? { overlayActionSecretHash } : {}),
    };
    for (const [id, item] of this.devices) {
      if (item.installationId === input.installationId || item.tokenHash === tokenHash) {
        this.devices.delete(id);
      }
    }
    this.devices.set(device.id, device);
    return device;
  }

  async findByInstallationId(installationId: string) {
    return [...this.devices.values()].find((item) => item.installationId === installationId);
  }

  async listForUser(userId: string) {
    return [...this.devices.values()].filter((device) => device.userId === userId);
  }

  async removeInstallation(userId: string, installationId: string) {
    for (const [id, item] of this.devices) {
      if (item.userId === userId && item.installationId === installationId) this.devices.delete(id);
    }
  }

  async removeInstallationWithToken(installationId: string, token: string, userId?: string) {
    const tokenHash = hashFcmToken(token);
    for (const [id, item] of this.devices) {
      if (
        item.installationId === installationId &&
        item.tokenHash === tokenHash &&
        (!userId || item.userId === userId)
      ) {
        this.devices.delete(id);
      }
    }
  }

  async removeInstallationById(installationId: string) {
    for (const [id, item] of this.devices) {
      if (item.installationId === installationId) this.devices.delete(id);
    }
  }

  async removeForUser(userId: string) {
    for (const [id, item] of this.devices) if (item.userId === userId) this.devices.delete(id);
  }
}

@Injectable()
export class MongoNotificationDeviceRepository implements NotificationDeviceRepository {
  constructor(
    @InjectModel(NotificationDevice.name, 'DATABASE_CONNECTION')
    private readonly model: Model<NotificationDevice>,
  ) {}

  async register(input: RegisterNotificationDevice) {
    const tokenHash = hashFcmToken(input.token);
    const { overlayActionSecret, ...rest } = input;
    // Both are unique. After a reinstall the same token can sit under the old installation.
    await this.model
      .deleteMany({ tokenHash, installationId: { $ne: input.installationId } })
      .exec();
    const value = await this.model
      .findOneAndUpdate(
        { installationId: input.installationId },
        {
          $set: {
            ...rest,
            tokenHash,
            ...(overlayActionSecret
              ? { overlayActionSecretHash: hashFcmToken(overlayActionSecret) }
              : {}),
          },
        },
        { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true, runValidators: true },
      )
      .select('+token +tokenHash +overlayActionSecretHash')
      .lean()
      .exec();
    return toStored(value);
  }

  async findByInstallationId(installationId: string) {
    const value = await this.model
      .findOne({ installationId })
      .select('+token +tokenHash +overlayActionSecretHash')
      .lean()
      .exec();
    return value ? toStored(value) : undefined;
  }

  async listForUser(userId: string) {
    const values = await this.model
      .find({
        userId,
        $or: [{ overlayOptIn: true }, { notificationOptIn: true }, { wallpaperOptIn: true }],
      })
      .select('+token +tokenHash')
      .lean()
      .exec();
    return values.map(toStored);
  }

  async removeInstallation(userId: string, installationId: string) {
    await this.model.deleteOne({ userId, installationId }).exec();
  }

  async removeInstallationWithToken(installationId: string, token: string, userId?: string) {
    await this.model
      .deleteOne({
        installationId,
        tokenHash: hashFcmToken(token),
        ...(userId ? { userId } : {}),
      })
      .exec();
  }

  async removeInstallationById(installationId: string) {
    await this.model.deleteOne({ installationId }).exec();
  }

  async removeForUser(userId: string) {
    await this.model.deleteMany({ userId }).exec();
  }
}
