import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from 'dotenv';

const explicitEnvPath = process.env.DOTENV_CONFIG_PATH?.trim();
if (explicitEnvPath) {
  config({ path: explicitEnvPath });
} else {
  const candidates = [
    resolve(process.cwd(), '.env'),
    resolve(__dirname, '../../.env'),
    resolve(__dirname, '../../../../../.env'),
  ];
  const envPath = candidates.find((candidate) => existsSync(candidate));
  if (envPath) {
    config({ path: envPath });
  }
}

const nodeEnvironment = process.env.NODE_ENV?.trim() || 'development';

if (nodeEnvironment === 'development' && !process.env.MONGO_URI?.trim()) {
  process.env.MONGO_URI = 'mongodb://127.0.0.1:27017/twohearts';
}
