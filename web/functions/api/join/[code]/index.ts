import type { JoinInfo, JoinResponse } from "../../../../../shared/api.ts";
import { groupByCode, MAX_MEMBERS, MEMBER_NAME_MAX } from "../../../_lib/groups.ts";
import { badRequest, HttpError, jsonResponse, param, readJson, route } from "../../../_lib/http.ts";
import { randomBase62, randomToken, sha256Hex } from "../../../_lib/ids.ts";
import { currentUser } from "../../../_lib/session.ts";
import { coords, isObject, text } from "../../../_lib/validate.ts";

/**
 * Guest link, no login needed. GET -> JoinInfo (names only). POST JoinRequest -> 201 JoinResponse | 409 group_full.
 * If the guest happens to be signed in, the row is linked to their account and they become friends with the owner,
 * so next time the owner can add them with one tap.
 */
export const onRequest = route({
  async GET(ctx) {
    const g = await groupByCode(ctx.env, param(ctx, "code"));
    const { results } = await ctx.env.DB.prepare("SELECT name FROM members WHERE group_id = ? ORDER BY position, created_at")
      .bind(g.id)
      .all<{ name: string }>();
    const body: JoinInfo = {
      groupName: g.name,
      ownerName: g.owner_name,
      members: results.map((r) => ({ name: r.name })),
      full: results.length >= MAX_MEMBERS,
    };
    return jsonResponse(body);
  },

  async POST(ctx) {
    const { request, env } = ctx;
    const g = await groupByCode(env, param(ctx, "code"));
    const body = await readJson(request);
    if (!isObject(body)) throw badRequest("Expected {name, label, lat, lon}");
    const name = text(body.name, "name", MEMBER_NAME_MAX);
    const label = text(body.label, "label", 80);
    const { lat, lon } = coords(body.lat, body.lon);
    const memberId = randomBase62(10);
    const memberToken = randomToken();
    const now = Date.now();
    // The cap is enforced inside the INSERT so concurrent joins can't overfill the group.
    const res = await env.DB.prepare(
      `INSERT INTO members (id, group_id, position, name, label, lat, lon, user_id, source, guest_token_hash, created_at, updated_at)
       SELECT ?, ?, (SELECT COALESCE(MAX(position), -1) + 1 FROM members WHERE group_id = ?), ?, ?, ?, ?, NULL, 'guest', ?, ?, ?
       WHERE (SELECT COUNT(*) FROM members WHERE group_id = ?) < ?`,
    )
      .bind(memberId, g.id, g.id, name, label, lat, lon, await sha256Hex(memberToken), now, now, g.id, MAX_MEMBERS)
      .run();
    if (!res.meta.changes) throw new HttpError(409, "group_full", "This group is full");
    const stmts = [env.DB.prepare("UPDATE groups SET updated_at = ? WHERE id = ?").bind(now, g.id)];
    const user = await currentUser(request, env);
    if (user && user.id !== g.owner_id) {
      const ins = "INSERT OR IGNORE INTO friendships (user_id, friend_id, created_at) VALUES (?, ?, ?)";
      stmts.push(
        env.DB.prepare("UPDATE members SET user_id = ? WHERE id = ?").bind(user.id, memberId),
        env.DB.prepare(ins).bind(user.id, g.owner_id, now),
        env.DB.prepare(ins).bind(g.owner_id, user.id, now),
      );
    }
    await env.DB.batch(stmts);
    const out: JoinResponse = { memberId, memberToken };
    return jsonResponse(out, 201);
  },
});
