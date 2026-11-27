import { Injectable } from '@nestjs/common';

export interface RecoveryNotifier {
  deliver(email: string, token: string): Promise<void>;
}

@Injectable()
export class NoopRecoveryNotifier implements RecoveryNotifier {
  async deliver(email: string, token: string): Promise<void> {
    // Delivery is intentionally provider-neutral in this phase. Tokens never enter logs or API responses.
    void email;
    void token;
  }
}
