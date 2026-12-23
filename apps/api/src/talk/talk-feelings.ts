import { STAGE_FEELING_IDS } from '../stage/stage-catalog.generated';
import { parseTalkAction, TalkActionInput } from './talk-actions';

/**
 * The stage's feelings (shared catalog, unity repo): the same ids as the app's picker. A phone ignores one it
 * does not know yet.
 */
export const talkFeelings = STAGE_FEELING_IDS;
export type TalkFeelingId = (typeof talkFeelings)[number];

/** Nobody stays sad on someone else's screen because they forgot to change it. */
export const FEELING_LIFETIME_MS = 4 * 60 * 60 * 1000;

/** One kept on by its owner stays until they take it away: far enough off that no phone hides it by itself. */
export const KEPT_LIFETIME_MS = 10 * 365 * 24 * 60 * 60 * 1000;

export interface TalkFeeling {
  feeling: TalkFeelingId;
  since: Date;
  kept?: boolean;
  expiresAt: Date;
}

export interface PublicTalkFeeling {
  feeling: TalkFeelingId;
  since: string;
  /** The phone hides it at this moment by itself; nothing more is sent. */
  expiresAt: string;
  /** Its owner keeps it on until they take it away. */
  kept?: true;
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
    ...(value.kept ? { kept: true as const } : {}),
  };
}

export interface SetFeelingInput extends TalkActionInput {
  /** null takes the feeling away. */
  feeling: TalkFeelingId | null;
}

export function parseSetFeeling(value: unknown): SetFeelingInput | undefined {
  const action = parseTalkAction(value);
  const feeling = (value as { feeling?: unknown } | null)?.feeling;
  if (!action || (feeling !== null && !isTalkFeeling(feeling))) return undefined;
  return { ...action, feeling };
}

export interface KeepFeelingInput extends TalkActionInput {
  keep: boolean;
}

export function parseKeepFeeling(value: unknown): KeepFeelingInput | undefined {
  const action = parseTalkAction(value);
  const keep = (value as { keep?: unknown } | null)?.keep;
  return action && typeof keep === 'boolean' ? { ...action, keep } : undefined;
}
