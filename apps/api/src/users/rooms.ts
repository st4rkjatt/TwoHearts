/** Every room a user can live in. The mobile catalog must know each of these ids. */
export const livingRoomIds = ['sage_studio', 'twilight_loft', 'indigo', 'rose'] as const;

export type LivingRoomId = (typeof livingRoomIds)[number];
