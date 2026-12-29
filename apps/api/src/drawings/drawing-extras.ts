/** One emoji, joined ones and skin tones too, and never a word: `emoji` on a stroke is drawn as it is. */
export const ONE_EMOJI =
  /^(?=.{1,12}$)\p{Extended_Pictographic}(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u200d|\ufe0f)*$/u;

/** What the partner can answer a drawing with, in one tap. */
export const DRAWING_REACTIONS = ['❤️', '😂', '🥺', '😘'] as const;
export type DrawingReaction = (typeof DRAWING_REACTIONS)[number];
