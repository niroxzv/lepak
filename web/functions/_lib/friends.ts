import type { Friend } from "../../../shared/api.ts";
import { randomBase62 } from "./ids.ts";
import { USER_COLS, type UserRow } from "./session.ts";
import type { AuthEnv } from "./types.ts";
import { placeFromRow } from "./validate.ts";

/** A friend as other users see them: never the email; home only because the caller is a friend. */
export const toFriend = (u: UserRow): Friend => ({
  id: u.id,
  name: u.name,
  picture: u.picture,
  home: placeFromRow(u.home_label, u.home_lat, u.home_lon),
});

export async function friendCode(env: AuthEnv, userId: string): Promise<string> {
  await env.DB.prepare("UPDATE users SET friend_code = ? WHERE id = ? AND friend_code IS NULL").bind(randomBase62(12), userId).run();
  const code = await env.DB.prepare("SELECT friend_code FROM users WHERE id = ?").bind(userId).first<string>("friend_code");
  if (!code) throw new Error("friend code missing");
  return code;
}

export async function listFriends(env: AuthEnv, userId: string): Promise<Friend[]> {
  const { results } = await env.DB.prepare(
    `SELECT ${USER_COLS} FROM friendships f JOIN users u ON u.id = f.friend_id WHERE f.user_id = ? ORDER BY u.name COLLATE NOCASE`,
  )
    .bind(userId)
    .all<UserRow>();
  return results.map(toFriend);
}
