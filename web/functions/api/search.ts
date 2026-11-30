import type { SearchResponse } from "../../../shared/api.ts";
import { cacheGet, cachePut, searchKey } from "../_lib/cache.ts";
import { preflight, withCors } from "../_lib/cors.ts";
import { errorResponse } from "../_lib/errors.ts";
import { normaliseHit, normaliseQuery } from "../_lib/normalise.ts";
import { hasCredentials, NoCredentialsError, oneMapSearch, UpstreamError } from "../_lib/onemap.ts";
import { hit, sharedHit } from "../_lib/ratelimit.ts";
import { intEnv, type Env } from "../_lib/types.ts";

const MAX_PAGE = 50;

export const onRequest: PagesFunction<Env & { DB?: D1Database }> = async ({ request, env, waitUntil }) => {
  const done = (r: Response) => withCors(request, env, r);
  if (request.method === "OPTIONS") return preflight(request, env);
  if (request.method !== "GET" && request.method !== "HEAD") {
    return done(errorResponse(405, "bad_query", "GET only", { allow: "GET, OPTIONS" }));
  }

  try {
    // 1. validate
    const url = new URL(request.url);
    const q = normaliseQuery(url.searchParams.get("q") ?? "");
    if (q.length < 2 || q.length > 80 || /[\u0000-\u001f\u007f]/.test(q)) {
      return done(errorResponse(400, "bad_query", "q must be 2 to 80 characters"));
    }
    const pageRaw = url.searchParams.get("page");
    const page = pageRaw === null || pageRaw === "" ? 1 : /^\d{1,3}$/.test(pageRaw) ? Number(pageRaw) : 0;
    if (page < 1 || page > MAX_PAGE) return done(errorResponse(400, "bad_query", `page must be 1 to ${MAX_PAGE}`));

    // 2. per-client limit (applies to cache hits too, they still cost a Function request)
    const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
    const perIp = hit(`ip:${ip}`, intEnv(env.RATE_PER_MIN, 30));
    if (!perIp.ok) return done(rateLimited(perIp.retryAfterS));

    // 3. cache
    const key = searchKey(q, page);
    const cached = await cacheGet(key);
    if (cached) return done(withHeader(cached, "x-lepak-cache", "HIT"));

    // 4. upstream, guarded by the global limit that protects OneMap's quota
    if (!hasCredentials(env)) return done(errorResponse(503, "no_credentials", "Address search is not configured"));
    // Cache misses cost OneMap quota, so they are also counted in D1, shared by every isolate:
    // random queries can't skip the cache to burn the quota and take search down for everyone.
    const globalLimit = intEnv(env.GLOBAL_PER_MIN, 200);
    let global = hit("global", globalLimit);
    if (global.ok) global = await sharedHit(env.DB, `s:${ip}`, intEnv(env.RATE_PER_MIN, 30));
    if (global.ok) global = await sharedHit(env.DB, "s:global", globalLimit);
    if (!global.ok) return done(rateLimited(global.retryAfterS));

    const body = await oneMapSearch(env, q, page);
    const rows = Array.isArray(body.results) ? body.results : [];
    const results = rows.map(normaliseHit).filter((h): h is NonNullable<typeof h> => h !== null).slice(0, 10);
    const totalPages = Number.isFinite(body.totalNumPages) ? Math.max(1, Number(body.totalNumPages)) : 1;
    const out: SearchResponse = { query: q, page, totalPages, results };

    const ttl = intEnv(env.CACHE_TTL_S, 86400);
    const res = new Response(JSON.stringify(out), {
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": `public, max-age=${ttl}` },
    });
    waitUntil(cachePut(key, res.clone()));
    return done(withHeader(res, "x-lepak-cache", "MISS"));
  } catch (e) {
    if (e instanceof NoCredentialsError) return done(errorResponse(503, "no_credentials", "Address search is not configured"));
    if (e instanceof UpstreamError) return done(errorResponse(502, "upstream", "Address search is unavailable right now"));
    return done(errorResponse(500, "internal", "Something went wrong"));
  }
};

function rateLimited(retryAfterS: number): Response {
  return errorResponse(429, "rate_limited", "Too many searches, try again shortly", { "retry-after": String(retryAfterS) });
}

function withHeader(res: Response, name: string, value: string): Response {
  const r = new Response(res.body, res);
  r.headers.set(name, value);
  return r;
}
