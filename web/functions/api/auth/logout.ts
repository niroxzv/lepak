import type { OkResponse } from "../../../../shared/api.ts";
import { jsonResponse, route } from "../../_lib/http.ts";
import { clearCookie, destroySession } from "../../_lib/session.ts";

/** POST /api/auth/logout -> OkResponse; deletes the session and clears the cookie (works signed out too). */
export const onRequest = route({
  async POST({ request, env }) {
    await destroySession(request, env);
    const body: OkResponse = { ok: true };
    return jsonResponse(body, 200, { "set-cookie": clearCookie(request) });
  },
});
