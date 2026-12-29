import { HttpException, Inject, Injectable } from '@nestjs/common';

import { ADMIN_STORE, type AdminAction, type AdminStore } from './admin.store';

export type AboutWhat = { userId?: string; reportId?: string; detail?: string };

@Injectable()
export class AdminActivity {
  constructor(@Inject(ADMIN_STORE) private readonly store: AdminStore) {}

  async note(by: string, action: AdminAction, about: AboutWhat = {}, failed = false) {
    await this.store.addLine({
      at: new Date(),
      by,
      action,
      ...about,
      ...(failed ? { failed } : {}),
    });
  }

  /**
   * Does it and writes it down. What was refused changed nothing and is not written; what broke half
   * way may have, so it is.
   */
  async doing<T>(
    by: string,
    action: AdminAction,
    about: AboutWhat,
    work: () => Promise<T>,
  ): Promise<T> {
    let result: T;
    try {
      result = await work();
    } catch (error) {
      if (!(error instanceof HttpException) || error.getStatus() >= 500) {
        await this.note(by, action, about, true).catch(() => undefined);
      }
      throw error;
    }
    await this.note(by, action, about);
    return result;
  }
}
