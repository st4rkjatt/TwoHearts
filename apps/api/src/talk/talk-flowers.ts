import { parseTalkAction, TalkActionInput } from './talk-actions';

/** One rose waits for each person at a time, for as long as it takes. */
export interface TalkFlower {
  /** The id of the action that sent it, so the same send can never make a second one. */
  id: string;
  sentAt: Date;
}

export interface PickedUpFlower {
  id: string;
  at: Date;
}

export interface PublicTalkFlower {
  id: string;
  sentAt: string;
}

export interface PublicPickedUpFlower {
  id: string;
  /** Server time, so both phones play the moment from the same point. */
  at: string;
}

/** How long a phone may still join the moment. Later it is simply over. */
export const PICKUP_MOMENT_MS = 10_000;

export function toPublicFlowers(
  flowers: Record<string, TalkFlower>,
): Record<string, PublicTalkFlower> {
  return Object.fromEntries(
    Object.entries(flowers).map(([userId, { id, sentAt }]) => [
      userId,
      { id, sentAt: sentAt.toISOString() },
    ]),
  );
}

export function toPublicPickUps(
  pickedUp: Record<string, PickedUpFlower>,
  now: Date,
): Record<string, PublicPickedUpFlower> {
  return Object.fromEntries(
    Object.entries(pickedUp)
      .filter(([, { at }]) => now.getTime() - at.getTime() < PICKUP_MOMENT_MS)
      .map(([userId, { id, at }]) => [userId, { id, at: at.toISOString() }]),
  );
}

export interface PickUpFlowerInput extends TalkActionInput {
  flowerId: string;
}

export function parsePickUpFlower(value: unknown): PickUpFlowerInput | undefined {
  const action = parseTalkAction(value);
  const flowerId = (value as { flowerId?: unknown } | null)?.flowerId;
  if (!action || typeof flowerId !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(flowerId)) {
    return undefined;
  }
  return { ...action, flowerId };
}
