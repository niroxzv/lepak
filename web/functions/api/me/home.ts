import { jsonResponse, readJson, route } from "../../_lib/http.ts";
import { meBody, requireUser } from "../../_lib/session.ts";
import { place } from "../../_lib/validate.ts";

/** PUT /api/me/home {label,lat,lon} | null -> MeResponse. Home is visible to you and your friends only. */
export const onRequest = route({
  async PUT({ request, env }) {
    const user = await requireUser(request, env);
    const body = await readJson(request);
    const home = body === null ? null : place(body);
    await env.DB.prepare("UPDATE users SET home_label = ?, home_lat = ?, home_lon = ?, updated_at = ? WHERE id = ?")
      .bind(home?.label ?? null, home?.lat ?? null, home?.lon ?? null, Date.now(), user.id)
      .run();
    return jsonResponse(meBody({ ...user, home_label: home?.label ?? null, home_lat: home?.lat ?? null, home_lon: home?.lon ?? null }));
  },
});
