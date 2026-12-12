import {
  STAGE_CHARACTER_GROUPS,
  STAGE_CHARACTER_IDS,
  STAGE_OUTFITS,
  type StageCharacterId,
} from '../stage/stage-catalog.generated';
import { avatarLooks, characterGroup, type AvatarLook } from './wardrobe';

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
 * The wardrobe look for a stage character, for what still draws looks (older apps, Talk until it moves to the
 * stage). Rahul and Priya keep their own look ("rahul-varsity"). The other characters keep the profile's
 * current look from the same group, or stand in as that group's Rahul or Priya.
 */
export function legacyLookFor(
  characterId: StageCharacterId,
  outfitId: string,
  currentLook?: AvatarLook,
): AvatarLook {
  const own = `${characterId}-${outfitId}`;
  if ((avatarLooks as readonly string[]).includes(own)) return own as AvatarLook;
  const group = stageCharacterGroup(characterId);
  if (currentLook && characterGroup(currentLook) === group) return currentLook;
  return group === 'Female' ? 'priya-hoodie' : 'rahul-hoodie';
}

/** The stage character and outfit an older app means by a wardrobe look ("priya-camp" is priya in camp). */
export function stageCharacterForLook(look: AvatarLook): {
  characterId: StageCharacterId;
  outfitId: string;
} {
  const [characterId, outfitId] = look.split('-') as [StageCharacterId, string];
  return { characterId, outfitId };
}
