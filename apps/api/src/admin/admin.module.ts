import { Module } from '@nestjs/common';

import { AccountDeletionModule } from '../account-deletion/account-deletion.module';
import { AuthRateLimiter } from '../auth/auth-rate-limiter';
import { AdminController } from './admin.controller';
import { AdminGuard } from './admin.guard';

@Module({
  imports: [AccountDeletionModule],
  controllers: [AdminController],
  providers: [AdminGuard, AuthRateLimiter],
})
export class AdminModule {}
