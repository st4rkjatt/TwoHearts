import { parseVisitAction, type VisitInput } from './talk-visits';

/**
 * A play fight while the two are together (a pillow fight, running from a slap, tag, soft punches, a kick). Each move goes to both phones at
 * once with the server's time on it; the phones work out from the same moves, in the same order, how it goes.
 * Nothing is kept: it lasts less than a minute.
 */
export const FIGHT_KINDS = ['pillow', 'slap', 'tag', 'punch', 'kick'] as const;
export const FIGHT_MOVES = [
  'start', 'ready', 'stop',
  'throw', 'left', 'right', 'catch', 'hit',
  'taps', 'caught', 'missed', 'turn',
  'block', 'kick', 'hop',
] as const;
export type FightKind = (typeof FIGHT_KINDS)[number];
export type FightMove = (typeof FIGHT_MOVES)[number];

export interface FightInput extends VisitInput {
  fightId: string;
  kind: FightKind;
  move: FightMove;
  /** How hard a throw is (0 to 100), which throw is answered, or how many taps so far. */
  amount: number;
}

export interface PublicFightMove {
  id: string;
  fightId: string;
  coupleId: string;
  visitId: string;
  kind: FightKind;
  move: FightMove;
  amount: number;
  from: string;
  at: string;
}

/** Taps in the longest game: 30 seconds, as fast as a finger goes. */
const MAX_AMOUNT = 999;
const ID = /^[A-Za-z0-9_-]{16,64}$/;

export function parseFight(value: unknown): FightInput | undefined {
  const visit = parseVisitAction(value);
  const { fightId, kind, move, amount = 0 } = (value ?? {}) as Record<string, unknown>;
  if (!visit || typeof fightId !== 'string' || !ID.test(fightId)) return undefined;
  if (!FIGHT_KINDS.includes(kind as FightKind) || !FIGHT_MOVES.includes(move as FightMove)) return undefined;
  if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 0 || amount > MAX_AMOUNT) return undefined;
  return { ...visit, fightId, kind: kind as FightKind, move: move as FightMove, amount };
}
