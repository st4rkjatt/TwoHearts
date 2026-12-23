import { STAGE_ACTION_SECONDS, STAGE_HOLD_ACTIONS, STAGE_TOGETHER_ACTIONS, StageActionId } from '../stage/stage-catalog.generated';
import { parseTalkAction, TalkActionInput } from './talk-actions';
import {
  parseVisitAction,
  toPublicVisit,
  type PublicTalkVisit,
  type VisitInput,
  type Visiting,
  type VisitRefusal,
} from './talk-visits';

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

/** How long asking for a Together moment waits for the other's answer. */
export const ASK_MS = 20_000;
/** How long after it was answered (or ran out) the asker's phone is still told how. */
export const ASK_SHOWN_MS = 8000;

/**
 * Asking the other to do a Together moment (a hug, a dance, a pillow fight). Nothing plays until they say yes;
 * then it plays on both phones as the asker's moment, under the ask's id. No answer within ASK_MS lets it go.
 */
export interface TalkAsk {
  /** The asking action's id; the moment plays under it, so it can never play twice. */
  id: string;
  from: string;
  action: StageActionId;
  visitId: string;
  at: Date;
  ended?: { how: 'accepted' | 'declined' | 'cancelled'; at: Date };
}

export interface PublicTalkAsk {
  id: string;
  from: string;
  action: StageActionId;
  at: string;
  /** When it runs out unanswered. */
  until: string;
  state: 'asking' | 'accepted' | 'declined' | 'cancelled' | 'expired';
}

export interface AskMomentInput extends VisitInput {
  action: StageActionId;
}

export interface AnswerMomentInput extends VisitInput {
  askId: string;
  /** Accept or decline is the other's; cancel is the asker's. */
  reply: 'accept' | 'decline' | 'cancel';
}

/** One change to what the two do: a moment, asking for a Together one, or answering that. */
export type MomentStep =
  | { play: TalkMoment }
  | { ask: TalkMoment }
  | { answer: { askId: string; reply: AnswerMomentInput['reply']; at: Date } };

/** A moment a little late over the network still counts; one that ended earlier is over. */
const LATE_MS = 1500;

export function isTalkMomentAction(value: unknown): value is StageActionId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(STAGE_ACTION_SECONDS, value);
}

export interface PlayMomentInput extends TalkActionInput {
  action: StageActionId;
  visitId?: string;
}

/** Either of the two ends what they do together early: both let go, or get up from the sofa. */
export const END_TOGETHER = 'end_together' as StageActionId;

/**
 * Done by both people together: only inside a visit, once both stand in the host's room (the stage catalog's
 * together actions: a hug, holding hands, a slow dance, resting on the sofa...), and ending one early.
 */
export const PAIRED_MOMENTS: readonly StageActionId[] = [...STAGE_TOGETHER_ACTIONS, END_TOGETHER];
const paired = (action: StageActionId) => PAIRED_MOMENTS.includes(action);

const playing = (m: TalkMoment, at: Date) => at.getTime() - new Date(m.at).getTime() < STAGE_ACTION_SECONDS[m.action] * 1000;

/** Held (a hug): it goes on until one of the two ends it, not for its seconds. */
const held = (m: TalkMoment) => STAGE_HOLD_ACTIONS.includes(m.action);

/** A held moment belongs to the visit it began in: one left over from an earlier visit is over. */
const heldIn = (m: TalkMoment, visit: PublicTalkVisit | null) =>
  !!visit?.acceptedAt && new Date(m.at).getTime() >= new Date(visit.acceptedAt).getTime();

/** What the two do together at this time (or are still letting go of), so nothing else starts over it. */
const busyWith = (moments: Record<string, TalkMoment>, visit: PublicTalkVisit | null, at: Date) =>
  Object.values(moments).filter(
    (m) => paired(m.action) && !endedBy(m, moments) && (held(m) ? heldIn(m, visit) : playing(m, at)),
  );

/**
 * What the next moment must wait for. A held one only for its own seconds: after that the next they both agree to
 * takes its place. An app from before holding shows no way to end it, and must not be stuck in it.
 */
const inTheWay = (moments: Record<string, TalkMoment>, visit: PublicTalkVisit | null, at: Date) =>
  busyWith(moments, visit, at).some((m) => playing(m, at));

/** A Together moment someone ended later on (the end_together after it). */
const endedBy = (m: TalkMoment, moments: Record<string, TalkMoment>) =>
  m.action !== END_TOGETHER &&
  Object.values(moments).some((e) => e.action === END_TOGETHER && new Date(e.at).getTime() >= new Date(m.at).getTime());

const ID = /^[A-Za-z0-9_-]{16,64}$/;

export function parseAskMoment(value: unknown): AskMomentInput | undefined {
  const what = (value as { action?: unknown } | null)?.action;
  if (!isTalkMomentAction(what) || !paired(what) || what === END_TOGETHER) return undefined;
  const visit = parseVisitAction(value);
  return visit && { ...visit, action: what };
}

export function parseAnswerMoment(value: unknown): AnswerMomentInput | undefined {
  const visit = parseVisitAction(value);
  const { askId, reply } = (value ?? {}) as { askId?: unknown; reply?: unknown };
  if (!visit || typeof askId !== 'string' || !ID.test(askId)) return undefined;
  if (reply !== 'accept' && reply !== 'decline' && reply !== 'cancel') return undefined;
  return { ...visit, askId, reply };
}

export function parsePlayMoment(value: unknown): PlayMomentInput | undefined {
  const what = (value as { action?: unknown } | null)?.action;
  if (!isTalkMomentAction(what)) return undefined;
  const action = paired(what) ? parseVisitAction(value) : parseTalkAction(value);
  return action ? { ...action, action: what } : undefined;
}

/** A physical interaction owns both actors until it completes or the visit ends. The
 * repository commits this decision against the same session version it was based on. */
export function nextMoments(
  session: Visiting & { moments: Record<string, TalkMoment>; ask?: TalkAsk },
  { userId, step, visitId }: { userId: string; step: MomentStep; visitId?: string },
): { moments: Record<string, TalkMoment>; ask?: TalkAsk } | { refused: VisitRefusal } {
  if ('play' in step) return played(session, userId, step.play, visitId);
  const at = 'ask' in step ? step.ask.at : step.answer.at;
  const visit = toPublicVisit(session.visit, at, session.awaySince);
  const together = visit?.state === 'together' && visit.id === visitId;
  const busy = inTheWay(session.moments, visit, at);
  const ask = session.ask;
  if ('ask' in step) {
    if (!together) return { refused: 'VISIT_GONE' };
    // One thing together at a time, asked or playing.
    if (busy || (ask && askState(ask, at) === 'asking')) return { refused: 'VISIT_BUSY' };
    const { action, id } = step.ask;
    return { moments: session.moments, ask: { id, from: userId, action, visitId: visitId!, at } };
  }
  const { askId, reply } = step.answer;
  if (!ask || ask.id !== askId || ask.visitId !== visitId || ask.ended) return { refused: 'VISIT_GONE' };
  // Only the other answers; only the asker takes it back.
  if ((ask.from === userId) !== (reply === 'cancel')) return { refused: 'VISIT_GONE' };
  if (askState(ask, at) === 'expired') return { refused: 'VISIT_EXPIRED' };
  if (reply !== 'accept') {
    return { moments: session.moments, ask: { ...ask, ended: { how: reply === 'cancel' ? 'cancelled' : 'declined', at } } };
  }
  if (!together) return { refused: 'VISIT_GONE' };
  if (busy) return { refused: 'VISIT_BUSY' };
  // The asker's moment from now on both phones; like any joint performance it replaces both solo moments.
  return {
    moments: { [ask.from]: { action: ask.action, id: ask.id, at } },
    ask: { ...ask, ended: { how: 'accepted', at } },
  };
}

function askState(ask: TalkAsk, now: Date): PublicTalkAsk['state'] {
  if (ask.ended) return ask.ended.how;
  return now.getTime() - new Date(ask.at).getTime() < ASK_MS ? 'asking' : 'expired';
}

/** The ask in the visit they are together in: while it waits, and for a little after it was answered. */
export function toPublicAsk(ask: TalkAsk | undefined, now: Date, visitId: string | undefined): PublicTalkAsk | undefined {
  if (!ask || !visitId || ask.visitId !== visitId) return undefined;
  const at = new Date(ask.at).getTime();
  const state = askState(ask, now);
  const over = ask.ended ? new Date(ask.ended.at).getTime() : at + ASK_MS;
  if (state !== 'asking' && now.getTime() - over > ASK_SHOWN_MS) return undefined;
  return {
    id: ask.id,
    from: ask.from,
    action: ask.action,
    at: new Date(at).toISOString(),
    until: new Date(at + ASK_MS).toISOString(),
    state,
  };
}

function played(
  session: Visiting & { moments: Record<string, TalkMoment> },
  userId: string,
  moment: TalkMoment,
  visitId?: string,
): { moments: Record<string, TalkMoment> } | { refused: VisitRefusal } {
  // Done together only when the other said yes (talk:moment:ask); ending one early needs no asking.
  if (paired(moment.action) && moment.action !== END_TOGETHER) return { refused: 'ASK_FIRST' };
  const visit = toPublicVisit(session.visit, moment.at, session.awaySince);
  const together = visit?.state === 'together';
  // Ending one early also outlasts "End moment": they may still be getting up from the sofa then.
  const left = visit?.state === 'leaving' || visit?.state === 'together';
  if (moment.action === END_TOGETHER) {
    if (!left || visit.id !== visitId) return { refused: 'VISIT_GONE' };
    const going = busyWith(session.moments, visit, moment.at).some((m) => m.action !== END_TOGETHER);
    // Nothing to end (it ended already, or by itself): nothing changes.
    if (!going) return { moments: session.moments };
    // What was ended goes now: a held one would come back once a later moment takes this end's place.
    const others = Object.entries(session.moments).filter(([, m]) => !paired(m.action));
    return { moments: { ...Object.fromEntries(others), [userId]: moment } };
  }
  if (paired(moment.action) && (!together || visit.id !== visitId)) return { refused: 'VISIT_GONE' };
  // One thing together at a time: until it is over, ended early, or done letting go after being ended.
  if (together && inTheWay(session.moments, visit, moment.at)) return { refused: 'VISIT_BUSY' };
  // A joint performance replaces either person's earlier solo moment, also after reconnect.
  return { moments: { ...(paired(moment.action) ? {} : session.moments), [userId]: moment } };
}

/** Only moments still playing (or held), by user id. `visit`: the one going on, for what the two do together. */
export function toPublicMoments(
  moments: Record<string, TalkMoment> | undefined,
  now: Date,
  visit: PublicTalkVisit | null = null,
): Record<string, PublicTalkMoment> {
  const out: Record<string, PublicTalkMoment> = {};
  for (const [userId, m] of Object.entries(moments ?? {})) {
    if (!isTalkMomentAction(m.action)) continue;
    if (paired(m.action) && visit?.state !== 'together' && m.action !== END_TOGETHER) continue;
    // A phone that joins after it was ended early does not play it again.
    if (endedBy(m, moments ?? {})) continue;
    const at = new Date(m.at);
    if (held(m) ? !heldIn(m, visit) : now.getTime() - at.getTime() > STAGE_ACTION_SECONDS[m.action] * 1000 + LATE_MS) continue;
    out[userId] = { action: m.action, id: m.id, at: at.toISOString() };
  }
  return out;
}
