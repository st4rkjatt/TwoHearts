import {
  STAGE_CHARACTER_GROUPS,
  STAGE_CHARACTER_IDS,
  STAGE_OUTFITS,
  type StageCharacterId,
} from '../stage/stage-catalog.generated';
import { avatarLooks, type AvatarLook } from './wardrobe';

/** The characters a profile can choose, from the shared stage catalog (unity repo). */
export const stageCharacterIds = STAGE_CHARACTER_IDS;
export type { StageCharacterId };

export function isStageCharacter(value: unknown): value is StageCharacterId {
  return typeof value === 'string' && (STAGE_CHARACTER_IDS as readonly string[]).includes(value);
}

export function isOutfitOf(characterId: StageCharacterId, outfitId: string): boolean {
  return STAGE_OUTFITS[characterId].includes(outfitId);
}

export function defaultOutfit(characterId: StageCharacterId): string {
  // The catalog generator guarantees every character has at least one outfit.
  return STAGE_OUTFITS[characterId][0] ?? 'default';
}

export function stageCharacterGroup(characterId: StageCharacterId): 'Male' | 'Female' {
  return STAGE_CHARACTER_GROUPS[characterId];
}

/**
 * The wardrobe look an older app shows for a stage character ("rahul-varsity"), so phones that only know
 * avatarLook keep showing the same person. Characters an older app does not have return undefined.
 */
export function legacyLookFor(
  characterId: StageCharacterId,
  outfitId: string,
): AvatarLook | undefined {
  const look = `${characterId}-${outfitId}`;
  return (avatarLooks as readonly string[]).includes(look) ? (look as AvatarLook) : undefined;
}

/** The stage character and outfit an older app means by a wardrobe look ("priya-camp" is priya in camp). */
export function stageCharacterForLook(look: AvatarLook): {
  characterId: StageCharacterId;
  outfitId: string;
} {
  const [characterId, outfitId] = look.split('-') as [StageCharacterId, string];
  return { characterId, outfitId };
}
