import { parseTalkAction, TalkActionInput } from './talk-actions';

/**
 * How each person rests in their Talk room: on the seat (the default), standing, in bed, having chai on the
 * seat, working at the desk's laptop, or cooking at the stove. Both phones draw it; a phone that does not know a posture yet shows the person seated.
 */
export const talkPostures = ['sit', 'stand', 'lie', 'chai', 'work', 'cook'] as const;
export type TalkPosture = (typeof talkPostures)[number];

export function isTalkPosture(value: unknown): value is TalkPosture {
  return (talkPostures as readonly unknown[]).includes(value);
}

export interface SetPostureInput extends TalkActionInput {
  posture: TalkPosture;
}

export function parseSetPosture(value: unknown): SetPostureInput | undefined {
  const action = parseTalkAction(value);
  const posture = (value as { posture?: unknown } | null)?.posture;
  if (!action || !isTalkPosture(posture)) return undefined;
  return { ...action, posture };
}

/** By user id; whoever sits is not listed, so a state without anyone up has no postures at all. */
export function toPublicPostures(
  postures: Record<string, TalkPosture> | undefined,
): Record<string, Exclude<TalkPosture, 'sit'>> {
  const out: Record<string, Exclude<TalkPosture, 'sit'>> = {};
  for (const [userId, posture] of Object.entries(postures ?? {}))
    if (posture !== 'sit' && isTalkPosture(posture)) out[userId] = posture;
  return out;
}
