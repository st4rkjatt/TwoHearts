/** The same ids as the app's picker. A phone ignores one it does not know yet. */
export const talkFeelings = [
  'happy',
  'loved',
  'calm',
  'sad',
  'missing',
  'bored',
  'crying',
] as const;
export type TalkFeelingId = (typeof talkFeelings)[number];

/** Nobody stays sad on someone else's screen because they forgot to change it. */
export const FEELING_LIFETIME_MS = 4 * 60 * 60 * 1000;

export interface TalkFeeling {
  feeling: TalkFeelingId;
  since: Date;
  expiresAt: Date;
}

export interface PublicTalkFeeling {
  feeling: TalkFeelingId;
  since: string;
  /** The phone hides it at this moment by itself; nothing more is sent. */
  expiresAt: string;
}

export function isTalkFeeling(value: unknown): value is TalkFeelingId {
  return (talkFeelings as readonly unknown[]).includes(value);
}

export function toPublicFeeling(
  value: TalkFeeling | undefined,
  now: Date,
): PublicTalkFeeling | undefined {
  if (!value || value.expiresAt <= now) return undefined;
  return {
    feeling: value.feeling,
    since: value.since.toISOString(),
    expiresAt: value.expiresAt.toISOString(),
  };
}

export interface SetFeelingInput {
  clientActionId: string;
  /** The couple it was chosen for, so a late retry can never reach a later partner. */
  coupleId: string;
  /** null takes the feeling away. */
  feeling: TalkFeelingId | null;
}

/** Checked by hand: socket messages do not pass through the HTTP validation. */
export function parseSetFeeling(value: unknown): SetFeelingInput | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { clientActionId, coupleId, feeling } = value as Record<string, unknown>;
  if (typeof clientActionId !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(clientActionId)) {
    return undefined;
  }
  if (typeof coupleId !== 'string' || coupleId.length === 0 || coupleId.length > 64) {
    return undefined;
  }
  if (feeling !== null && !isTalkFeeling(feeling)) return undefined;
  return { clientActionId, coupleId, feeling };
}
