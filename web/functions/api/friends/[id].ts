import type { OkResponse } from "../../../../shared/api.ts";
import { jsonResponse, param, route } from "../../_lib/http.ts";
import { requireUser } from "../../_lib/session.ts";

/** DELETE /api/friends/:id -> OkResponse; removes the friendship both ways (idempotent). */
export const onRequest = route({
  async DELETE(ctx) {
    const user = await requireUser(ctx.request, ctx.env);
    const other = param(ctx, "id");
    await ctx.env.DB.prepare("DELETE FROM friendships WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)")
      .bind(user.id, other, other, user.id)
      .run();
    const out: OkResponse = { ok: true };
    return jsonResponse(out);
  },
});
