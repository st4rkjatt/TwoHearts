import { STAGE_ROOM_IDS, type StageRoomId } from '../stage/stage-catalog.generated';

/** Every room a user can live in: the shared stage catalog's rooms (unity repo). */
export const livingRoomIds = STAGE_ROOM_IDS;

export type LivingRoomId = StageRoomId;
