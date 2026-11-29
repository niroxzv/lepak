import { groupName, listGroups, loadGroup, MAX_GROUPS, memberStatements, planMembers } from "../../_lib/groups.ts";
import { badRequest, HttpError, jsonResponse, readJson, route } from "../../_lib/http.ts";
import { randomBase62 } from "../../_lib/ids.ts";
import { requireUser } from "../../_lib/session.ts";
import { isObject, kinds } from "../../_lib/validate.ts";

/** GET /api/groups -> GroupSummary[]. POST /api/groups CreateGroupRequest -> 201 Group. */
export const onRequest = route({
  async GET({ request, env }) {
    const user = await requireUser(request, env);
    return jsonResponse(await listGroups(env, user.id));
  },

  async POST({ request, env }) {
    const user = await requireUser(request, env);
    const body = await readJson(request);
    if (!isObject(body)) throw badRequest("Expected a JSON object");
    const name = groupName(body.name);
    const k = kinds(body.kinds);
    const plans = await planMembers(env, user.id, body.members ?? [], []);
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM groups WHERE owner_id = ?").bind(user.id).first<number>("n");
    if ((count ?? 0) >= MAX_GROUPS) throw new HttpError(409, "too_many_groups", `At most ${MAX_GROUPS} groups`);

    const id = randomBase62(10);
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO groups (id, owner_id, name, kinds, guest_code, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(
        id,
        user.id,
        name,
        JSON.stringify(k),
        randomBase62(12),
        now,
        now,
      ),
      ...memberStatements(env, id, plans, now),
    ]);
    return jsonResponse(await loadGroup(env, id, user.id), 201);
  },
});
