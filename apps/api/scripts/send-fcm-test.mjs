import { randomUUID } from 'node:crypto';
import { createSign } from 'node:crypto';
import { readFile } from 'node:fs/promises';

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

async function getAccessToken(serviceAccount) {
  const now = Math.floor(Date.now() / 1000);
  const header = encode({ alg: 'RS256', typ: 'JWT' });
  const claims = encode({
    iss: serviceAccount.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: serviceAccount.token_uri,
    iat: now,
    exp: now + 3600,
  });
  const input = `${header}.${claims}`;
  const signature = createSign('RSA-SHA256')
    .update(input)
    .sign(serviceAccount.private_key, 'base64url');
  const response = await fetch(serviceAccount.token_uri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${input}.${signature}`,
    }),
  });
  const result = await response.json();
  if (!response.ok || typeof result.access_token !== 'string') {
    throw new Error(`Google OAuth token request failed (${response.status}).`);
  }
  return result.access_token;
}

let token = process.env.FCM_TEST_DEVICE_TOKEN;
if (!token && process.env.FCM_TEST_DEVICE_PREFS_FILE) {
  const prefsXml = await readFile(process.env.FCM_TEST_DEVICE_PREFS_FILE, 'utf8');
  token = prefsXml.match(/<string name="device_token">([^<]+)<\/string>/)?.[1];
}
if (!token) {
  throw new Error('Set FCM_TEST_DEVICE_TOKEN or FCM_TEST_DEVICE_PREFS_FILE.');
}

const eventId = process.env.FCM_TEST_EVENT_ID ?? randomUUID();
const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
if (!credentialsPath) {
  throw new Error('Set GOOGLE_APPLICATION_CREDENTIALS to the service-account JSON path.');
}

const serviceAccount = JSON.parse(await readFile(credentialsPath, 'utf8'));
if (
  serviceAccount.type !== 'service_account' ||
  !serviceAccount.private_key ||
  !serviceAccount.client_email
) {
  throw new Error('The configured credentials file is not a service-account JSON file.');
}

const accessToken = await getAccessToken(serviceAccount);
const response = await fetch(
  `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(serviceAccount.project_id)}/messages:send`,
  {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      message: {
        token,
        data: {
          kind: 'overlay-test',
          eventId,
          sentAt: Date.now().toString(),
        },
        android: {
          priority: 'NORMAL',
          ttl: '3600s',
        },
      },
    }),
  },
);
const result = await response.json();
if (!response.ok || typeof result.name !== 'string') {
  const errorCode = result.error?.status ?? 'UNKNOWN';
  const detail = String(result.error?.message ?? 'No additional detail provided.')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 300);
  throw new Error(`FCM send failed (${response.status}; ${errorCode}): ${detail}`);
}

process.stdout.write(`${JSON.stringify({ eventId, messageName: result.name })}\n`);
