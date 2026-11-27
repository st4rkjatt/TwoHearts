export type HealthStatus = 'ok' | 'degraded';

export type DatabaseStatus = 'disabled' | 'connecting' | 'connected' | 'disconnected' | 'error';

export interface HealthResponse {
  status: 'ok';
  service: 'twohearts-api';
  environment: string;
  timestamp: string;
}

export interface ReadinessResponse {
  status: HealthStatus;
  service: 'twohearts-api';
  environment: string;
  timestamp: string;
  database: {
    configured: boolean;
    status: DatabaseStatus;
  };
}

export interface ApiErrorResponse {
  success: false;
  error: {
    code: string;
    message: string;
    requestId?: string;
  };
}
