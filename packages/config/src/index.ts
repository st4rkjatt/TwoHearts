export type EnvironmentName = 'development' | 'test' | 'production';

export interface AppEnvironment {
  nodeEnv: EnvironmentName;
  port: number;
  mongoUri?: string;
  sentryDsn?: string;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  allowedOrigins: string[];
  authJwtSecret?: string;
  pairingCodeSecret?: string;
}

const allowedEnvironments: EnvironmentName[] = ['development', 'test', 'production'];
const allowedLogLevels: AppEnvironment['logLevel'][] = ['debug', 'info', 'warn', 'error'];

function readString(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key];
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function readPort(input: Record<string, unknown>): number {
  const rawPort = readString(input, 'PORT') ?? '3000';
  const port = Number(rawPort);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }

  return port;
}

export function loadEnvironment(input: Record<string, unknown> = {}): AppEnvironment {
  const rawEnvironment = readString(input, 'NODE_ENV') ?? 'development';
  const nodeEnv = allowedEnvironments.includes(rawEnvironment as EnvironmentName)
    ? (rawEnvironment as EnvironmentName)
    : undefined;

  if (!nodeEnv) {
    throw new Error('NODE_ENV must be development, test, or production');
  }

  const rawLogLevel = readString(input, 'LOG_LEVEL') ?? 'info';
  const logLevel = allowedLogLevels.includes(rawLogLevel as AppEnvironment['logLevel'])
    ? (rawLogLevel as AppEnvironment['logLevel'])
    : undefined;

  if (!logLevel) {
    throw new Error('LOG_LEVEL must be debug, info, warn, or error');
  }

  const allowedOrigins = (readString(input, 'ALLOWED_ORIGINS') ?? '*')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  const mongoUri = readString(input, 'MONGO_URI');
  const sentryDsn = readString(input, 'SENTRY_DSN');
  const authJwtSecret = readString(input, 'AUTH_JWT_SECRET');
  const pairingCodeSecret = readString(input, 'PAIRING_CODE_SECRET');

  if (nodeEnv === 'production' && !authJwtSecret) {
    throw new Error('AUTH_JWT_SECRET is required in production');
  }
  if (nodeEnv === 'production' && !pairingCodeSecret) {
    throw new Error('PAIRING_CODE_SECRET is required in production');
  }

  return {
    nodeEnv,
    port: readPort(input),
    ...(mongoUri ? { mongoUri } : {}),
    ...(sentryDsn ? { sentryDsn } : {}),
    logLevel,
    allowedOrigins,
    ...(authJwtSecret ? { authJwtSecret } : {}),
    ...(pairingCodeSecret ? { pairingCodeSecret } : {}),
  };
}
