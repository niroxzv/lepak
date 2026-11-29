import { HttpError, jsonResponse, readJson, route } from "../../_lib/http.ts";
import { InvalidToken, JwksUnavailable, verifyGoogleIdToken } from "../../_lib/google.ts";
import { randomBase62 } from "../../_lib/ids.ts";
import { createSession, meBody, type UserRow } from "../../_lib/session.ts";
import { isObject } from "../../_lib/validate.ts";

/** POST /api/auth/google {credential} -> MeResponse + session cookie. */
export const onRequest = route({
  async POST({ request, env }) {
    if (!env.GOOGLE_CLIENT_ID) throw new HttpError(503, "not_configured", "Sign-in is not configured");
    const body = await readJson(request);
    if (!isObject(body) || typeof body.credential !== "string") throw new HttpError(400, "bad_request", "credential is required");
    let id;
    try {
      id = await verifyGoogleIdToken(body.credential, env.GOOGLE_CLIENT_ID);
    } catch (e) {
      if (e instanceof InvalidToken) throw new HttpError(401, "unauthorized", "Google sign-in could not be verified");
      if (e instanceof JwksUnavailable) throw new HttpError(502, "upstream", "Google sign-in is unavailable right now");
      throw e;
    }
    const now = Date.now();
    const user = await env.DB.prepare(
      `INSERT INTO users (id, google_sub, email, name, picture, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (google_sub) DO UPDATE SET email = excluded.email, name = excluded.name, picture = excluded.picture, updated_at = excluded.updated_at
       RETURNING id, name, picture, home_label, home_lat, home_lon`,
    )
      .bind(randomBase62(10), id.sub, id.email, id.name, id.picture, now, now)
      .first<UserRow>();
    if (!user) throw new Error("upsert failed");
    const cookie = await createSession(request, env, user.id);
    return jsonResponse(meBody(user), 200, { "set-cookie": cookie });
  },
});
