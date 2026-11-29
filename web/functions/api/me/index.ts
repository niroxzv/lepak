import type { OkResponse } from "../../../../shared/api.ts";
import { jsonResponse, route } from "../../_lib/http.ts";
import { clearCookie, meBody, requireUser } from "../../_lib/session.ts";

/**
 * GET /api/me -> MeResponse | 401.
 * DELETE /api/me -> OkResponse: deletes the account. Sessions, own groups (and their members) and friendships go
 * with it (ON DELETE CASCADE); rows in other people's groups keep the name/place but lose the account link.
 */
export const onRequest = route({
  async GET({ request, env }) {
    return jsonResponse(meBody(await requireUser(request, env)));
  },
  async DELETE({ request, env }) {
    const u = await requireUser(request, env);
    await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(u.id).run();
    const body: OkResponse = { ok: true };
    return jsonResponse(body, 200, { "set-cookie": clearCookie(request) });
  },
});
