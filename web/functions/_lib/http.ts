import { errorResponse, type ErrorCode } from "./errors.ts";
import { hit, sharedHit } from "./ratelimit.ts";
import { intEnv, type AuthEnv } from "./types.ts";

/** Thrown inside route handlers; route() turns it into an ApiError response. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly headers: Record<string, string>;
  constructor(status: number, code: ErrorCode, message: string, headers: Record<string, string> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export const badRequest = (message: string) => new HttpError(400, "bad_request", message);
export const notFound = (message = "Not found") => new HttpError(404, "not_found", message);

export type Ctx = Parameters<PagesFunction<AuthEnv>>[0];
type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
type Handler = (ctx: Ctx) => Promise<Response>;

const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const MAX_BODY = 16_384;

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

function allowedOrigins(env: AuthEnv): string[] {
  return (env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

/** Credentialed CORS for local dev origins in ALLOWED_ORIGINS (production is same origin). */
function cors(req: Request, env: AuthEnv, res: Response, methods: string): Response {
  const origin = req.headers.get("origin");
  const out = new Response(res.body, res);
  if (origin) out.headers.append("vary", "Origin");
  if (origin && allowedOrigins(env).includes(origin)) {
    out.headers.set("access-control-allow-origin", origin);
    out.headers.set("access-control-allow-credentials", "true");
    if (req.method === "OPTIONS") {
      out.headers.set("access-control-allow-methods", methods);
      out.headers.set("access-control-allow-headers", "content-type, x-member-token");
      out.headers.set("access-control-max-age", "86400");
    }
  }
  return out;
}

/** CSRF guard (Origin + JSON content type) and the per-client write rate limit. */
async function guardWrite(req: Request, env: AuthEnv): Promise<HttpError | null> {
  const origin = req.headers.get("origin");
  if (!origin || (origin !== new URL(req.url).origin && !allowedOrigins(env).includes(origin))) {
    return new HttpError(403, "bad_origin", "Cross-site request refused");
  }
  const type = (req.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (type !== "application/json") return new HttpError(415, "unsupported_media_type", "Content-Type must be application/json");
  const ip = req.headers.get("cf-connecting-ip") ?? "unknown";
  const limit = intEnv(env.WRITE_PER_MIN, 30);
  let r = hit(`w:${ip}`, limit);
  if (r.ok) r = await sharedHit(env.DB, `w:${ip}`, limit);
  if (!r.ok) return new HttpError(429, "rate_limited", "Too many changes, try again shortly", { "retry-after": String(r.retryAfterS) });
  return null;
}

/** Builds a Pages Function from per-method handlers: OPTIONS, 405, CSRF/rate guard, errors, CORS. */
export function route(handlers: Partial<Record<Method, Handler>>): PagesFunction<AuthEnv> {
  const methods = [...Object.keys(handlers), "OPTIONS"].join(", ");
  return async (ctx) => {
    const { request, env } = ctx;
    const done = (r: Response) => cors(request, env, r, methods);
    if (request.method === "OPTIONS") return done(new Response(null, { status: 204 }));
    const h = handlers[request.method as Method];
    if (!h) return done(errorResponse(405, "method_not_allowed", `${methods} only`, { allow: methods }));
    try {
      if (WRITES.has(request.method)) {
        const g = await guardWrite(request, env);
        if (g) throw g;
      }
      return done(await h(ctx));
    } catch (e) {
      if (e instanceof HttpError) return done(errorResponse(e.status, e.code, e.message, e.headers));
      return done(errorResponse(500, "internal", "Something went wrong")); // nothing logged: no PII in logs
    }
  };
}

/** Parses the JSON body; an empty body gives undefined. */
export async function readJson(req: Request): Promise<unknown> {
  const text = await req.text();
  if (text.length > MAX_BODY) throw new HttpError(413, "bad_request", "Body too large");
  if (text.trim() === "") return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw badRequest("Body is not valid JSON");
  }
}

export function param(ctx: Ctx, name: string): string {
  const v = (ctx.params as Record<string, string | string[] | undefined>)[name];
  return Array.isArray(v) ? (v[0] ?? "") : (v ?? "");
}
