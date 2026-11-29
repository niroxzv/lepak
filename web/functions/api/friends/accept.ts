import type { AcceptFriendResponse } from "../../../../shared/api.ts";
import { toFriend } from "../../_lib/friends.ts";
import { notFound, jsonResponse, readJson, route } from "../../_lib/http.ts";
import { USER_COLS, requireUser, type UserRow } from "../../_lib/session.ts";
import { isObject } from "../../_lib/validate.ts";

/** POST /api/friends/accept {code} -> AcceptFriendResponse. Mutual; your own code and repeats are no-ops. */
export const onRequest = route({
  async POST({ request, env }) {
    const user = await requireUser(request, env);
    const body = await readJson(request);
    const code = isObject(body) ? body.code : undefined;
    const other =
      typeof code === "string" && /^[0-9A-Za-z]{12}$/.test(code)
        ? await env.DB.prepare(`SELECT ${USER_COLS} FROM users u WHERE u.friend_code = ?`).bind(code).first<UserRow>()
        : null;
    if (!other) throw notFound("Friend code not found");
    if (other.id === user.id) {
      const out: AcceptFriendResponse = { friend: null };
      return jsonResponse(out);
    }
    const now = Date.now();
    const ins = "INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)";
    await env.DB.batch([env.DB.prepare(ins).bind(user.id, other.id, now), env.DB.prepare(ins).bind(other.id, user.id, now)]);
    const out: AcceptFriendResponse = { friend: toFriend(other) };
    return jsonResponse(out);
  },
});
