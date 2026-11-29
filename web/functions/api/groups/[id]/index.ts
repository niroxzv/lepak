import type { OkResponse } from "../../../../../shared/api.ts";
import { groupName, loadGroup, memberRows, memberStatements, planMembers, requireGroup } from "../../../_lib/groups.ts";
import { badRequest, jsonResponse, param, readJson, route } from "../../../_lib/http.ts";
import { requireUser } from "../../../_lib/session.ts";
import { isObject, kinds } from "../../../_lib/validate.ts";

/** GET / PATCH / DELETE /api/groups/:id. Owner only; anyone else gets 404. */
export const onRequest = route({
  async GET(ctx) {
    const user = await requireUser(ctx.request, ctx.env);
    return jsonResponse(await requireGroup(ctx.env, param(ctx, "id"), user.id));
  },

  async PATCH(ctx) {
    const { request, env } = ctx;
    const user = await requireUser(request, env);
    const group = await requireGroup(env, param(ctx, "id"), user.id);
    const body = await readJson(request);
    if (!isObject(body)) throw badRequest("Expected a JSON object");
    const name = body.name === undefined ? group.name : groupName(body.name);
    const k = body.kinds === undefined ? group.kinds : kinds(body.kinds);
    const now = Date.now();
    const stmts = [
      env.DB.prepare("UPDATE groups SET name = ?, kinds = ?, updated_at = ? WHERE id = ?").bind(name, JSON.stringify(k), now, group.id),
    ];
    if (body.members !== undefined) {
      const plans = await planMembers(env, user.id, body.members, await memberRows(env, group.id));
      stmts.push(...memberStatements(env, group.id, plans, now));
    }
    await env.DB.batch(stmts);
    return jsonResponse(await loadGroup(env, group.id, user.id));
  },

  async DELETE(ctx) {
    const user = await requireUser(ctx.request, ctx.env);
    const group = await requireGroup(ctx.env, param(ctx, "id"), user.id);
    await ctx.env.DB.prepare("DELETE FROM groups WHERE id = ? AND owner_id = ?").bind(group.id, user.id).run();
    const body: OkResponse = { ok: true };
    return jsonResponse(body);
  },
});
