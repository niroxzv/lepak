import type { FriendCodeResponse } from "../../../../shared/api.ts";
import { friendCode } from "../../_lib/friends.ts";
import { jsonResponse, route } from "../../_lib/http.ts";
import { requireUser } from "../../_lib/session.ts";

/** GET /api/friends/code -> FriendCodeResponse (created on first call). */
export const onRequest = route({
  async GET({ request, env }) {
    const user = await requireUser(request, env);
    const body: FriendCodeResponse = { code: await friendCode(env, user.id) };
    return jsonResponse(body);
  },
});
