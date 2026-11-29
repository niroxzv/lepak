import { listFriends } from "../../_lib/friends.ts";
import { jsonResponse, route } from "../../_lib/http.ts";
import { requireUser } from "../../_lib/session.ts";

/** GET /api/friends -> Friend[] (with their home, which only friends can see). */
export const onRequest = route({
  async GET({ request, env }) {
    const user = await requireUser(request, env);
    return jsonResponse(await listFriends(env, user.id));
  },
});
