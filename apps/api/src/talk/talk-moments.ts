import { STAGE_ACTION_SECONDS, StageActionId } from '../stage/stage-catalog.generated';
import { parseTalkAction, TalkActionInput } from './talk-actions';
import { parseVisitAction, toPublicVisit, type Visiting, type VisitRefusal } from './talk-visits';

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
  visitId?: string;
}

/** Done by both people together: only inside a visit, once both stand in the host's room. */
export const PAIRED_MOMENTS: readonly StageActionId[] = ['hold_hands', 'hug', 'handshake', 'sit_together'];
const paired = (action: StageActionId) => PAIRED_MOMENTS.includes(action);

export function parsePlayMoment(value: unknown): PlayMomentInput | undefined {
  const what = (value as { action?: unknown } | null)?.action;
  if (!isTalkMomentAction(what)) return undefined;
  const action = paired(what) ? parseVisitAction(value) : parseTalkAction(value);
  return action ? { ...action, action: what } : undefined;
}

/** A physical interaction owns both actors until it completes or the visit ends. The
 * repository commits this decision against the same session version it was based on. */
export function nextMoments(
  session: Visiting & { moments: Record<string, TalkMoment> },
  { userId, moment, visitId }: { userId: string; moment: TalkMoment; visitId?: string },
): { moments: Record<string, TalkMoment> } | { refused: VisitRefusal } {
  const visit = toPublicVisit(session.visit, moment.at, session.awaySince);
  const together = visit?.state === 'together';
  if (paired(moment.action) && (!together || visit.id !== visitId)) return { refused: 'VISIT_GONE' };
  if (together && Object.values(session.moments).some((m) =>
    paired(m.action) && moment.at.getTime() - m.at.getTime() < STAGE_ACTION_SECONDS[m.action] * 1000,
  )) return { refused: 'VISIT_BUSY' };
  // A joint performance replaces either person's earlier solo moment, also after reconnect.
  return { moments: { ...(paired(moment.action) ? {} : session.moments), [userId]: moment } };
}

/** Only moments still playing, by user id. */
export function toPublicMoments(
  moments: Record<string, TalkMoment> | undefined,
  now: Date,
  together = false,
): Record<string, PublicTalkMoment> {
  const out: Record<string, PublicTalkMoment> = {};
  for (const [userId, m] of Object.entries(moments ?? {})) {
    if (!isTalkMomentAction(m.action)) continue;
    if (paired(m.action) && !together) continue;
    const at = new Date(m.at);
    if (now.getTime() - at.getTime() > STAGE_ACTION_SECONDS[m.action] * 1000 + LATE_MS) continue;
    out[userId] = { action: m.action, id: m.id, at: at.toISOString() };
  }
  return out;
}
