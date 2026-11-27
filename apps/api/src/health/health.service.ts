import { Injectable } from '@nestjs/common';
import type { HealthResponse, ReadinessResponse } from '@twohearts/contracts';

import { DatabaseStatusService } from '../database/database.module';

@Injectable()
export class HealthService {
  constructor(private readonly databaseStatus: DatabaseStatusService) {}

  getLive(): HealthResponse {
    return {
      status: 'ok',
      service: 'twohearts-api',
      environment: process.env.NODE_ENV ?? 'development',
      timestamp: new Date().toISOString(),
    };
  }

  getReady(): ReadinessResponse {
    const database = this.databaseStatus.getStatus();

    return {
      status: database.status === 'connected' ? 'ok' : 'degraded',
      service: 'twohearts-api',
      environment: process.env.NODE_ENV ?? 'development',
      timestamp: new Date().toISOString(),
      database,
    };
  }
}
