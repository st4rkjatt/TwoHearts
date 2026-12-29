import { CONTACT_EMAIL } from '../legal/contact';

type Suspendable = { suspendedAt?: Date; suspendedUntil?: Date };

/** Out for good, unless the team lets them back in: a suspension without an end. */
export const isBanned = ({ suspendedAt, suspendedUntil }: Suspendable): boolean =>
  suspendedAt !== undefined && suspendedUntil === undefined;

/** Kept out right now, for a time or for good. */
export const isSuspended = (user: Suspendable, now: Date): boolean =>
  isBanned(user) || (user.suspendedAt !== undefined && user.suspendedUntil! > now);

export const APPEAL = `If you think this is a mistake, write to ${CONTACT_EMAIL} from the email address of your account.`;

/** Shown by the app when they try to sign in. */
export function suspensionMessage({ suspendedUntil }: Suspendable): string {
  if (!suspendedUntil) return `This account is banned for good. ${APPEAL}`;
  const day = suspendedUntil.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
  return `This account is suspended until ${day}. ${APPEAL}`;
}
