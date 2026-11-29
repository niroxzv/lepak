import { loadGroup, requireGroup } from "../../../_lib/groups.ts";
import { jsonResponse, param, route } from "../../../_lib/http.ts";
import { randomBase62 } from "../../../_lib/ids.ts";
import { requireUser } from "../../../_lib/session.ts";

/** POST /api/groups/:id/rotate-code -> Group with a new guestCode. The old link (and guests' edit access) stops working. */
export const onRequest = route({
  async POST(ctx) {
    const user = await requireUser(ctx.request, ctx.env);
    const group = await requireGroup(ctx.env, param(ctx, "id"), user.id);
    await ctx.env.DB.prepare("UPDATE groups SET guest_code = ?, updated_at = ? WHERE id = ? AND owner_id = ?")
      .bind(randomBase62(12), Date.now(), group.id, user.id)
      .run();
    return jsonResponse(await loadGroup(ctx.env, group.id, user.id));
  },
});
