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
