import { parseTalkAction, TalkActionInput } from './talk-actions';

/** What can be sent. It began with the rose alone, so everything here is still called a flower. */
export const GIFTS = {
  rose: 'a rose',
  flowers: 'flowers',
  food: 'food',
  tea: 'tea',
  coffee: 'coffee',
  biscuits: 'biscuits',
  cake: 'a cake',
  chocolates: 'chocolates',
  maggi: 'maggi',
  momos: 'momos',
  burger: 'a burger',
  icecream: 'an ice cream',
  teddy: 'a teddy',
  letter: 'a love letter',
  balloon: 'a heart balloon',
  pillow: 'a cheeky pillow',
  sorry: 'a “sorry” ice cream',
} as const;
export type Gift = keyof typeof GIFTS;

const isGift = (value: unknown): value is Gift =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(GIFTS, value);

/** One gift waits in each person's delivery box at a time, for as long as it takes. */
export interface TalkFlower {
  /** The id of the action that sent it, so the same send can never make a second one. */
  id: string;
  sentAt: Date;
  /** Missing on one sent before there was anything but roses. */
  item?: Gift;
}

export interface PickedUpFlower {
  id: string;
  at: Date;
  item?: Gift;
}

export interface PublicTalkFlower {
  id: string;
  sentAt: string;
  item: Gift;
}

export interface PublicPickedUpFlower {
  id: string;
  /** Server time, so both phones play the moment from the same point. */
  at: string;
  item: Gift;
}

/** How long a phone may still join the moment. Later it is simply over. */
export const PICKUP_MOMENT_MS = 14_000;

export function toPublicFlowers(
  flowers: Record<string, TalkFlower>,
): Record<string, PublicTalkFlower> {
  return Object.fromEntries(
    Object.entries(flowers).map(([userId, { id, sentAt, item }]) => [
      userId,
      { id, sentAt: sentAt.toISOString(), item: item ?? 'rose' },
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
      .map(([userId, { id, at, item }]) => [
        userId,
        { id, at: at.toISOString(), item: item ?? 'rose' },
      ]),
  );
}

export interface SendFlowerInput extends TalkActionInput {
  item: Gift;
}

/** A phone from before the other gifts names none: a rose. */
export function parseSendFlower(value: unknown): SendFlowerInput | undefined {
  const action = parseTalkAction(value);
  const item = (value as { item?: unknown } | null)?.item ?? 'rose';
  return action && isGift(item) ? { ...action, item } : undefined;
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
