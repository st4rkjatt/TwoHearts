import { Controller, Get } from '@nestjs/common';
import type { HealthResponse, ReadinessResponse } from '@twohearts/contracts';

import { HealthService } from './health.service';

@Controller('health')
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Get('live')
  getLive(): HealthResponse {
    return this.healthService.getLive();
  }

  @Get('ready')
  getReady(): ReadinessResponse {
    return this.healthService.getReady();
  }
}
