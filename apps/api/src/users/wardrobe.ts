export const avatarLooks = [
  'rahul-hoodie',
  'rahul-varsity',
  'rahul-camp',
  'priya-hoodie',
  'priya-varsity',
  'priya-camp',
] as const;

export type AvatarLook = (typeof avatarLooks)[number];

export function characterGroup(look: AvatarLook): 'Male' | 'Female' {
  return look.startsWith('rahul-') ? 'Male' : 'Female';
}
