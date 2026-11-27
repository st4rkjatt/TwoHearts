import { HealthService } from './health.service';

describe('HealthService', () => {
  it('reports a live service without database credentials', () => {
    const service = new HealthService({
      getStatus: () => ({ configured: false, status: 'disabled' }),
    } as never);

    expect(service.getLive()).toMatchObject({
      status: 'ok',
      service: 'twohearts-api',
    });
  });

  it('reports degraded readiness when the optional database is disabled', () => {
    const service = new HealthService({
      getStatus: () => ({ configured: false, status: 'disabled' }),
    } as never);

    expect(service.getReady()).toMatchObject({
      status: 'degraded',
      database: { configured: false, status: 'disabled' },
    });
  });
});
