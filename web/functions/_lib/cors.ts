import type { Env } from "./types.ts";

/** Same origin in production, so CORS only matters for local dev. Returns a copy of `res` with CORS headers. */
export function withCors(req: Request, env: Env, res: Response): Response {
  const origin = req.headers.get("origin");
  const allowed = (env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const out = new Response(res.body, res);
  if (origin) out.headers.append("vary", "Origin");
  if (origin && allowed.includes(origin)) out.headers.set("access-control-allow-origin", origin);
  return out;
}

export function preflight(req: Request, env: Env): Response {
  const res = withCors(req, env, new Response(null, { status: 204 }));
  res.headers.set("access-control-allow-methods", "GET, OPTIONS");
  res.headers.set("access-control-max-age", "86400");
  return res;
}
