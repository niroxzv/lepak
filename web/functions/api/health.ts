import type { HealthResponse } from "../../../shared/api.ts";
import { withCors, preflight } from "../_lib/cors.ts";
import { tokenStatus } from "../_lib/onemap.ts";
import { errorResponse } from "../_lib/errors.ts";
import { VERSION, type Env } from "../_lib/types.ts";

export const onRequest: PagesFunction<Env> = async ({ request, env }) => {
  if (request.method === "OPTIONS") return preflight(request, env);
  if (request.method !== "GET" && request.method !== "HEAD") {
    return withCors(request, env, errorResponse(405, "bad_query", "GET only", { allow: "GET, OPTIONS" }));
  }
  const body: HealthResponse = { ok: true, version: VERSION, onemap: tokenStatus(env) };
  return withCors(
    request,
    env,
    new Response(JSON.stringify(body), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } }),
  );
};
