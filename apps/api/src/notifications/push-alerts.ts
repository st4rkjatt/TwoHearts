/**
 * What a push may say. Everything here travels through Google and can light up a locked phone, so
 * it names what kind of thing happened and nothing else: no words of a message, no feeling, no
 * code, no link, no name. The app fetches the rest after it has checked who is signed in.
 */

/** The switches in the app's notification settings. */
export const ALERT_KINDS = [
  'messages',
  'notes',
  'reactions',
  'pairing',
  'feelings',
  'gifts',
  'drawings',
] as const;
export type AlertKind = (typeof ALERT_KINDS)[number];

export type AlertChoices = {
  /** Kinds this phone does not want to ring for. Missing: it wants all of them. */
  mutedKinds?: AlertKind[];
  /** Minutes after local midnight. Both or neither; from 22:30 to 07:00 runs over midnight. */
  quietFrom?: number;
  quietTo?: number;
  /** IANA name, so that quiet hours keep to the clock on the wall through summer time. */
  timeZone?: string;
};

export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function minuteOfDay(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(now);
  const part = (type: string) => Number(parts.find((item) => item.type === type)?.value ?? 0);
  return part('hour') * 60 + part('minute');
}

export function isQuietNow(choices: AlertChoices, now: Date): boolean {
  const { quietFrom, quietTo, timeZone } = choices;
  if (quietFrom === undefined || quietTo === undefined || quietFrom === quietTo) return false;
  const minute = minuteOfDay(now, timeZone && isTimeZone(timeZone) ? timeZone : 'UTC');
  return quietFrom < quietTo
    ? minute >= quietFrom && minute < quietTo
    : minute >= quietFrom || minute < quietTo;
}

/** Whether this phone may ring for this kind right now. The inbox keeps the entry either way. */
export function mayRing(choices: AlertChoices, kind: AlertKind, now: Date): boolean {
  return !choices.mutedKinds?.includes(kind) && !isQuietNow(choices, now);
}

export type AlertType =
  | 'message'
  | 'love-note'
  | 'reaction'
  | 'invite-request'
  | 'connected'
  | 'draw-invite'
  | 'talk-call'
  | 'drawing-reaction'
  | 'warning'
  | 'news'
  | 'nudge';

type AlertWords = {
  kind: AlertKind;
  /** The Android channel. An app from before the channels were split shows it under messages. */
  channel: 'messages' | 'pairing';
  title: string;
  body: string;
  ttlSeconds: number;
};

const HOUR = 60 * 60;

export const ALERT_WORDS: Record<AlertType, AlertWords> = {
  message: {
    kind: 'messages',
    channel: 'messages',
    title: 'New message in Feelmii',
    body: 'Open Talk to read it',
    ttlSeconds: 24 * HOUR,
  },
  'love-note': {
    kind: 'notes',
    channel: 'messages',
    title: 'New love note in Feelmii',
    body: 'Open Feelmii to read it',
    ttlSeconds: 24 * HOUR,
  },
  reaction: {
    kind: 'reactions',
    channel: 'messages',
    title: 'New reaction in Feelmii',
    body: 'Open Talk to see it',
    ttlSeconds: 24 * HOUR,
  },
  'invite-request': {
    kind: 'pairing',
    channel: 'pairing',
    title: 'Connection request received',
    body: 'Open Feelmii to check it and answer',
    ttlSeconds: 2 * HOUR,
  },
  connected: {
    kind: 'pairing',
    channel: 'pairing',
    title: 'You are connected',
    body: 'Your space for two is ready',
    ttlSeconds: 24 * HOUR,
  },
  'draw-invite': {
    kind: 'drawings',
    channel: 'messages',
    title: 'Come and draw together',
    body: 'Open Feelmii to join the canvas',
    ttlSeconds: 10 * 60,
  },
  'talk-call': {
    kind: 'messages',
    channel: 'messages',
    title: 'Come to Talk',
    body: 'Your partner is calling you',
    ttlSeconds: 5 * 60,
  },
  'drawing-reaction': {
    kind: 'reactions',
    channel: 'messages',
    title: 'New reaction in Feelmii',
    body: 'Open Feelmii to see it',
    ttlSeconds: 24 * HOUR,
  },
  warning: {
    kind: 'messages',
    channel: 'messages',
    title: 'A message from the Feelmii team',
    body: 'Open Feelmii to read it',
    ttlSeconds: 24 * HOUR,
  },
  news: {
    kind: 'messages',
    channel: 'messages',
    title: 'News from Feelmii',
    body: 'Open Feelmii to read it',
    ttlSeconds: 24 * HOUR,
  },
  nudge: {
    kind: 'pairing',
    channel: 'pairing',
    title: 'Feelmii is made for two',
    body: 'Open Feelmii to invite your partner',
    // Tomorrow it would come at an odd hour.
    ttlSeconds: 4 * HOUR,
  },
};

/**
 * Feelings and gifts still travel as a `mood-card`, which every installed app understands. An app
 * from before today writes `senderName (mood)` and the message on the notification, so all three
 * must be harmless; a newer one uses its own words for the `actionType`.
 */
export const CARD_SENDER = 'Your partner';
export const CARD_MOOD = 'new moment';
const CARD_WORDS: Record<string, string> = {
  mood: 'Open Feelmii to see it',
  rose: 'Something is waiting for you in Talk',
  flower: 'Something is waiting for you in Feelmii',
  hug: 'Something warm is waiting in Feelmii',
  makeup: 'Something is waiting for you in Feelmii',
  knock: 'Open Talk to see who is at your door',
};
export const cardWords = (actionType: string): string =>
  CARD_WORDS[actionType] ?? 'Open Feelmii to see it';
export const cardKind = (actionType: string): AlertKind =>
  actionType === 'mood' ? 'feelings' : 'gifts';

export const DRAWING_TITLE = 'A drawing for you';

/** One notification on the phone per tag: the next one of the same tag takes its place. */
export const chatTag = (coupleId: string): string => `chat:${coupleId}`;
export const noteTag = (coupleId: string): string => `note:${coupleId}`;
export const reactionTag = (coupleId: string): string => `reaction:${coupleId}`;
export const inviteTag = (coupleId: string): string => `invite:${coupleId}`;
export const connectedTag = (coupleId: string): string => `connected:${coupleId}`;
/** Starts like the other reactions, so that a row of them makes one sound. */
export const drawingReactionTag = (coupleId: string): string => `reaction:drawing:${coupleId}`;
export const drawTag = (coupleId: string): string => `draw:${coupleId}`;
export const callTag = (coupleId: string): string => `call:${coupleId}`;
export const reactionAlertId = (messageId: string): string => `reaction:${messageId}`;
