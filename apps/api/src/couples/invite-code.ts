import { createHmac, randomBytes, randomInt } from 'node:crypto';

/** Unambiguous uppercase alphabet (omits 0, O, 1, I, L, U) — 30^8 ≈ 656B codes. */
export const INVITE_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export const INVITE_CODE_LENGTH = 8;
export const MAX_INVITE_FAILED_ATTEMPTS = 5;

const INVITE_CODE_REGEX = new RegExp(`^[${INVITE_CODE_ALPHABET}]{${INVITE_CODE_LENGTH}}$`);
const MATCH_EMOJIS = ['🌹', '💗', '✨', '🌙', '🍓', '🦋', '💌', '🌸', '🫶', '☕'] as const;

export function createInviteCode(): string {
  let out = '';
  for (let i = 0; i < INVITE_CODE_LENGTH; i += 1) {
    out += INVITE_CODE_ALPHABET[randomInt(0, INVITE_CODE_ALPHABET.length)];
  }
  return out;
}

export function formatInviteCode(code: string): string {
  const normalized = normalizeInviteCode(code);
  if (normalized.length !== INVITE_CODE_LENGTH) return normalized;
  return `${normalized.slice(0, 4)} · ${normalized.slice(4)}`;
}

export function normalizeInviteCode(raw: string): string {
  return raw.toUpperCase().replace(/[\s\-·•_.\u200B-\u200D\uFEFF]/g, '');
}

export function isValidInviteCode(raw: string): boolean {
  return INVITE_CODE_REGEX.test(normalizeInviteCode(raw));
}

export function normalizeLegacyCode(raw: string): string {
  return raw.replace(/[\s\-·•_.\u200B-\u200D\uFEFF]/g, '');
}

export function createInviteToken(): string {
  return randomBytes(32).toString('base64url');
}

export function isValidInviteToken(raw: string): boolean {
  return /^[A-Za-z0-9_-]{32,128}$/.test(raw);
}

export function deriveMatchVerification(
  secret: string,
  coupleId: string,
  requesterUserId: string,
): { matchCode: string; matchEmoji: string } {
  const digest = createHmac('sha256', secret)
    .update(`invite-match:${coupleId}:${requesterUserId}`)
    .digest();
  const numeric = ((digest[0] ?? 0) * 256 + (digest[1] ?? 0)) % 100;
  const emojiIndex = (digest[2] ?? 0) % MATCH_EMOJIS.length;
  return {
    matchCode: String(numeric).padStart(2, '0'),
    matchEmoji: MATCH_EMOJIS[emojiIndex] ?? '🌹',
  };
}

export function buildInviteUrl(token: string): string {
  const base = process.env.INVITE_BASE_URL?.trim();
  if (base && /^https:\/\//i.test(base)) {
    const clean = base.replace(/\/+$/, '');
    return `${clean}/join#t=${encodeURIComponent(token)}`;
  }
  return `twohearts://pairing?t=${encodeURIComponent(token)}`;
}
