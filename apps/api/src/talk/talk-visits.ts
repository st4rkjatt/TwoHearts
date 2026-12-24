import { parseTalkAction, TalkActionInput } from './talk-actions';

/** How long a knock waits for an answer. */
export const KNOCK_MS = 30_000;
/** How long someone who was told "not now" lets it be. */
export const COOLDOWN_MS = 60_000;
/**
 * From "Come in" until they stand together: the door opens, the guest walks in, the host gets up
 * (T5.5, approved preview visit-enter.mp4). Both phones play it; the app has the same number.
 */
export const ENTER_MS = 7000;
/**
 * After "End moment": goodbye, the guest walks out, the host sits down, and the guest comes home
 * and sits (T5.6, approved previews visit-leave.mp4). Nobody can knock meanwhile.
 */
export const LEAVE_MS = 13_000;
/** How long a phone may still be told how a knock ended. Later it is simply over. */
export const ENDED_MOMENT_MS = 10_000;
/**
 * Out of Talk this long (app closed, in the background, no connection), a visit ends (T5.8). Short of that nobody
 * walks home by themselves: the guest goes, or the host sends them off.
 */
export const AWAY_MS = 5 * 60_000;

/**
 * The couple's last visit. Only what people did is stored; what time alone changes (a knock that
 * ran out, having walked in) is worked out from it, so nothing can be left hanging.
 */
export interface TalkVisit {
  /** The id of the action that knocked, so the same knock can never make a second one. */
  id: string;
  guest: string;
  host: string;
  knockedAt: Date;
  acceptedAt?: Date;
  leftAt?: Date;
  ended?: { how: 'declined' | 'cancelled'; at: Date };
}

export interface Visiting {
  visit?: TalkVisit;
  /** By guest: not before then. */
  knockAgainAt: Record<string, Date>;
  /** Who is out of Talk while a knock or visit goes on, and since when. */
  awaySince?: Record<string, Date>;
}

/**
 * When a visit ends by itself because someone has been out of Talk too long: AWAY_MS after the
 * first of the two left, but never counting from before "Come in".
 */
export function leftByItself(
  visit: TalkVisit,
  awaySince: Record<string, Date> = {},
): Date | undefined {
  if (!visit.acceptedAt || visit.leftAt || visit.ended) return undefined;
  const accepted = visit.acceptedAt.getTime();
  const away = [awaySince[visit.guest], awaySince[visit.host]]
    .filter((at): at is Date => at instanceof Date)
    .map((at) => Math.max(at.getTime(), accepted));
  return away.length ? new Date(Math.min(...away) + AWAY_MS) : undefined;
}

/** ASK_FIRST: a Together moment is asked for (talk:moment:ask), and plays once the other says yes. */
export type VisitRefusal = 'VISIT_BUSY' | 'VISIT_TOO_SOON' | 'VISIT_EXPIRED' | 'VISIT_GONE' | 'ASK_FIRST';

/** What an action does to a visit. `done`: it was so already. */
export type VisitStep = { to: Visiting } | { done: true } | { refused: VisitRefusal };

type VisitState =
  'knocking' | 'entering' | 'together' | 'leaving' | 'declined' | 'cancelled' | 'expired';

export interface PublicTalkVisit {
  id: string;
  guest: string;
  host: string;
  state: VisitState;
  /** When this state began, by the clock of the server. */
  since: string;
  /** When time alone ends this state; a phone can go on by itself. */
  until?: string;
  knockedAt: string;
  acceptedAt?: string;
}

const after = (date: Date, ms: number) => new Date(date.getTime() + ms);

function stateOf(
  visit: TalkVisit,
  now: Date,
  awaySince?: Record<string, Date>,
): { state: VisitState | 'over'; since: Date; until?: Date } {
  const { acceptedAt, ended, knockedAt } = visit;
  const gone = leftByItself(visit, awaySince);
  const leftAt = visit.leftAt ?? (gone && gone <= now ? gone : undefined);
  const passing = (state: VisitState, since: Date, ms: number, then: VisitState | 'over') => {
    const until = after(since, ms);
    return now < until ? { state, since, until } : { state: then, since: until };
  };
  if (ended) return passing(ended.how, ended.at, ENDED_MOMENT_MS, 'over');
  if (leftAt) return passing('leaving', leftAt, LEAVE_MS, 'over');
  if (acceptedAt) {
    const entered = passing('entering', acceptedAt, ENTER_MS, 'together');
    // Together until they go, or until someone has been away too long.
    return entered.state === 'together' && gone ? { ...entered, until: gone } : entered;
  }
  const knock = passing('knocking', knockedAt, KNOCK_MS, 'expired');
  return knock.state === 'expired'
    ? passing('expired', knock.since, ENDED_MOMENT_MS, 'over')
    : knock;
}

export function toPublicVisit(
  visit: TalkVisit | undefined,
  now: Date,
  awaySince?: Record<string, Date>,
): PublicTalkVisit | null {
  if (!visit) return null;
  const { since, state, until } = stateOf(visit, now, awaySince);
  if (state === 'over') return null;
  const { acceptedAt, guest, host, id, knockedAt } = visit;
  return {
    id,
    guest,
    host,
    state,
    since: since.toISOString(),
    ...(until ? { until: until.toISOString() } : {}),
    knockedAt: knockedAt.toISOString(),
    ...(acceptedAt ? { acceptedAt: acceptedAt.toISOString() } : {}),
  };
}

/** Only those who still have to wait. */
export function toPublicKnockAgain(
  knockAgainAt: Record<string, Date>,
  now: Date,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(knockAgainAt)
      .filter(([, at]) => at > now)
      .map(([userId, at]) => [userId, at.toISOString()]),
  );
}

export function knock(
  { awaySince, knockAgainAt, visit }: Visiting,
  { guest, host, id, now }: { id: string; guest: string; host: string; now: Date },
): VisitStep {
  if (visit?.id === id) return { done: true };
  const state = visit ? stateOf(visit, now, awaySince).state : 'over';
  if (['knocking', 'entering', 'together', 'leaving'].includes(state)) {
    return { refused: 'VISIT_BUSY' };
  }
  if ((knockAgainAt[guest] ?? now) > now) return { refused: 'VISIT_TOO_SOON' };
  return { to: { visit: { id, guest, host, knockedAt: now }, knockAgainAt } };
}

type Who = { userId: string; visitId: string; now: Date };

export function respond(
  { knockAgainAt, visit }: Visiting,
  { accept, now, userId, visitId }: Who & { accept: boolean },
): VisitStep {
  if (visit?.id !== visitId || visit.host !== userId) return { refused: 'VISIT_GONE' };
  const { state } = stateOf(visit, now);
  // Answered the same way on another phone of theirs.
  if (accept ? visit.acceptedAt && !visit.leftAt : visit.ended?.how === 'declined') {
    return { done: true };
  }
  if (!visit.acceptedAt && !visit.ended && state !== 'knocking') {
    return { refused: 'VISIT_EXPIRED' };
  }
  if (state !== 'knocking') return { refused: 'VISIT_GONE' };
  if (accept) return { to: { visit: { ...visit, acceptedAt: now }, knockAgainAt } };
  return {
    to: {
      visit: { ...visit, ended: { how: 'declined', at: now } },
      knockAgainAt: { ...knockAgainAt, [visit.guest]: after(now, COOLDOWN_MS) },
    },
  };
}

/** The guest changes their mind at the door. */
export function cancel(
  { knockAgainAt, visit }: Visiting,
  { now, userId, visitId }: Who,
): VisitStep {
  if (visit?.id !== visitId || visit.guest !== userId) return { refused: 'VISIT_GONE' };
  if (visit.ended?.how === 'cancelled') return { done: true };
  if (visit.acceptedAt || visit.ended) return { refused: 'VISIT_GONE' };
  if (stateOf(visit, now).state !== 'knocking') return { refused: 'VISIT_EXPIRED' };
  return { to: { visit: { ...visit, ended: { how: 'cancelled', at: now } }, knockAgainAt } };
}

/** Either of the two ends it, at any moment, and nobody is asked. */
export function leave(
  { awaySince, knockAgainAt, visit }: Visiting,
  { now, visitId }: Omit<Who, 'userId'>,
): VisitStep {
  if (visit?.id !== visitId) return { refused: 'VISIT_GONE' };
  // Ended already, by someone or by itself.
  const gone = leftByItself(visit, awaySince);
  if (visit.leftAt || (gone && gone <= now)) return { done: true };
  if (!visit.acceptedAt) return { refused: 'VISIT_GONE' };
  return { to: { visit: { ...visit, leftAt: now }, knockAgainAt } };
}

export interface VisitInput extends TalkActionInput {
  visitId: string;
}

export interface RespondInput extends VisitInput {
  accept: boolean;
}

export function parseVisitAction(value: unknown): VisitInput | undefined {
  const action = parseTalkAction(value);
  const visitId = (value as { visitId?: unknown } | null)?.visitId;
  if (!action || typeof visitId !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(visitId)) {
    return undefined;
  }
  return { ...action, visitId };
}

export function parseVisitAnswer(value: unknown): RespondInput | undefined {
  const action = parseVisitAction(value);
  const answer = (value as { answer?: unknown } | null)?.answer;
  if (!action || (answer !== 'accept' && answer !== 'decline')) return undefined;
  return { ...action, accept: answer === 'accept' };
}
