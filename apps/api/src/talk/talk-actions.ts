export interface TalkActionInput {
  clientActionId: string;
  /** The couple it was meant for, so a late retry can never reach a later partner. */
  coupleId: string;
}

/** Checked by hand: socket messages do not pass through the HTTP validation. */
export function parseTalkAction(value: unknown): TalkActionInput | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { clientActionId, coupleId } = value as Record<string, unknown>;
  if (typeof clientActionId !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(clientActionId)) {
    return undefined;
  }
  if (typeof coupleId !== 'string' || coupleId.length === 0 || coupleId.length > 64) {
    return undefined;
  }
  return { clientActionId, coupleId };
}
