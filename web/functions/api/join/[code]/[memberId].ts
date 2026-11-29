import type { GroupMember, OkResponse } from "../../../../../shared/api.ts";
import { groupByCode, MEMBER_NAME_MAX } from "../../../_lib/groups.ts";
import { badRequest, jsonResponse, notFound, param, readJson, route, type Ctx } from "../../../_lib/http.ts";
import { sha256Hex } from "../../../_lib/ids.ts";
import { coords, isObject, text } from "../../../_lib/validate.ts";

/** A guest's own entry: PUT JoinRequest -> GroupMember, DELETE -> OkResponse. Header X-Member-Token required. */
async function target(ctx: Ctx): Promise<{ groupId: string; memberId: string; tokenHash: string }> {
  const g = await groupByCode(ctx.env, param(ctx, "code"));
  const memberId = param(ctx, "memberId");
  const token = ctx.request.headers.get("x-member-token") ?? "";
  if (!/^[0-9A-Za-z]{10}$/.test(memberId) || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw notFound("Member not found");
  return { groupId: g.id, memberId, tokenHash: await sha256Hex(token) };
}

const OWN = "id = ? AND group_id = ? AND source = 'guest' AND guest_token_hash = ?";

export const onRequest = route({
  async PUT(ctx) {
    const t = await target(ctx);
    const body = await readJson(ctx.request);
    if (!isObject(body)) throw badRequest("Expected {name, label, lat, lon}");
    const name = text(body.name, "name", MEMBER_NAME_MAX);
    const label = text(body.label, "label", 80);
    const { lat, lon } = coords(body.lat, body.lon);
    const now = Date.now();
    const res = await ctx.env.DB.prepare(`UPDATE members SET name = ?, label = ?, lat = ?, lon = ?, updated_at = ? WHERE ${OWN}`)
      .bind(name, label, lat, lon, now, t.memberId, t.groupId, t.tokenHash)
      .run();
    if (!res.meta.changes) throw notFound("Member not found");
    await ctx.env.DB.prepare("UPDATE groups SET updated_at = ? WHERE id = ?").bind(now, t.groupId).run();
    const out: GroupMember = { id: t.memberId, name, label, lat, lon, userId: null, source: "guest" };
    return jsonResponse(out);
  },

  async DELETE(ctx) {
    const t = await target(ctx);
    const res = await ctx.env.DB.prepare(`DELETE FROM members WHERE ${OWN}`).bind(t.memberId, t.groupId, t.tokenHash).run();
    if (!res.meta.changes) throw notFound("Member not found");
    await ctx.env.DB.prepare("UPDATE groups SET updated_at = ? WHERE id = ?").bind(Date.now(), t.groupId).run();
    const out: OkResponse = { ok: true };
    return jsonResponse(out);
  },
});
