import { Injectable, OnModuleInit } from '@nestjs/common';

import { AuthService } from '../auth/auth.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MessagesGateway } from './messages.gateway';

/** After a new password nobody stays connected, and no phone hears about the account any more. */
@Injectable()
export class SessionCloser implements OnModuleInit {
  constructor(
    private readonly auth: AuthService,
    private readonly gateway: MessagesGateway,
    private readonly notifications: NotificationsService,
  ) {}

  onModuleInit(): void {
    this.auth.onSessionsEnded(async (userId) => {
      this.gateway.disconnectUser(userId);
      await this.notifications.forgetDevices(userId);
    });
  }
}
