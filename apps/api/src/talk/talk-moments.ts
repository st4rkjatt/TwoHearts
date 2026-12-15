import { STAGE_ACTION_SECONDS, StageActionId } from '../stage/stage-catalog.generated';
import { parseTalkAction, TalkActionInput } from './talk-actions';

/**
 * A moment: one short action someone plays on their character (a smile, a wave, a dance). The last one per
 * person is kept with when it started, so a phone that joins or reconnects while it still plays catches up
 * with it, and one that comes back later does not replay it. Ids come from the shared stage catalog.
 */
export interface TalkMoment {
  action: StageActionId;
  /** The phone's action id: the same moment is never played twice. */
  id: string;
  at: Date;
}

export interface PublicTalkMoment {
  action: StageActionId;
  id: string;
  at: string;
}

/** A moment a little late over the network still counts; one that ended earlier is over. */
const LATE_MS = 1500;

export function isTalkMomentAction(value: unknown): value is StageActionId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(STAGE_ACTION_SECONDS, value);
}

export interface PlayMomentInput extends TalkActionInput {
  action: StageActionId;
}

export function parsePlayMoment(value: unknown): PlayMomentInput | undefined {
  const action = parseTalkAction(value);
  const what = (value as { action?: unknown } | null)?.action;
  if (!action || !isTalkMomentAction(what)) return undefined;
  return { ...action, action: what };
}

/** Only moments still playing, by user id. */
export function toPublicMoments(
  moments: Record<string, TalkMoment> | undefined,
  now: Date,
): Record<string, PublicTalkMoment> {
  const out: Record<string, PublicTalkMoment> = {};
  for (const [userId, m] of Object.entries(moments ?? {})) {
    if (!isTalkMomentAction(m.action)) continue;
    const at = new Date(m.at);
    if (now.getTime() - at.getTime() > STAGE_ACTION_SECONDS[m.action] * 1000 + LATE_MS) continue;
    out[userId] = { action: m.action, id: m.id, at: at.toISOString() };
  }
  return out;
}
