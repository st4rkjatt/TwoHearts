/** Every socket of one person. Reaches them wherever they are in the app, and only them. */
export function userRoom(userId: string): string {
  return `user:${userId}`;
}
