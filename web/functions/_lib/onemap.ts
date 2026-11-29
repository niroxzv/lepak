import { cacheGet, cachePut, TOKEN_KEY } from "./cache.ts";
import type { Env } from "./types.ts";

const BASE = "https://www.onemap.gov.sg/api";
const TOKEN_URL = `${BASE}/auth/post/getToken`;
const SEARCH_URL = `${BASE}/common/elastic/search`;
const REFRESH_MARGIN_MS = 6 * 3600_000; // refresh 6 h before OneMap's 3-day expiry
const DEFAULT_LIFETIME_MS = 3 * 24 * 3600_000;
const TIMEOUT_MS = 8000;

export class NoCredentialsError extends Error {}
export class UpstreamError extends Error {}

interface TokenState {
  token: string;
  refreshAt: number;
}

// Per-isolate state. The Cache API copy lets fresh isolates in the same data centre reuse the token.
let mem: TokenState | null = null;
let inflight: Promise<string> | null = null;
let lastTokenFailed = false;

export function hasCredentials(env: Env): boolean {
  return Boolean(env.ONEMAP_EMAIL && env.ONEMAP_PASSWORD);
}

/** For /api/health: reports state without calling OneMap. */
export function tokenStatus(env: Env): "ok" | "no_credentials" | "token_error" {
  if (!hasCredentials(env)) return "no_credentials";
  return lastTokenFailed ? "token_error" : "ok";
}

export function resetOneMapState(): void {
  mem = null;
  inflight = null;
  lastTokenFailed = false;
}

function valid(s: TokenState | null | undefined, now: number): s is TokenState {
  return Boolean(s && s.token && s.refreshAt > now);
}

async function fromCache(now: number): Promise<TokenState | null> {
  const res = await cacheGet(TOKEN_KEY);
  if (!res) return null;
  try {
    const s = (await res.json()) as TokenState;
    return valid(s, now) ? s : null;
  } catch {
    return null;
  }
}

async function fetchToken(env: Env): Promise<TokenState> {
  let res: Response;
  try {
    res = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ email: env.ONEMAP_EMAIL, password: env.ONEMAP_PASSWORD }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    lastTokenFailed = true;
    throw new UpstreamError("token request failed");
  }
  const body = await res.json().then(
    (j: unknown) => j as { access_token?: unknown; expiry_timestamp?: unknown } | null,
    () => null,
  );
  if (!res.ok || !body || typeof body.access_token !== "string" || !body.access_token) {
    lastTokenFailed = true;
    throw new UpstreamError(`token request rejected (${res.status})`);
  }
  const now = Date.now();
  // expiry_timestamp is epoch seconds (string or number); tolerate milliseconds; default to 3 days.
  let expiryMs = Number(body.expiry_timestamp);
  if (!Number.isFinite(expiryMs) || expiryMs <= 0) expiryMs = now + DEFAULT_LIFETIME_MS;
  else if (expiryMs < 1e11) expiryMs *= 1000;
  let refreshAt = expiryMs - REFRESH_MARGIN_MS;
  if (refreshAt <= now) refreshAt = Math.max(now + 60_000, expiryMs - 60_000); // odd/short expiry: use what there is
  const state = { token: body.access_token, refreshAt };
  lastTokenFailed = false;
  mem = state;
  const ttl = Math.max(60, Math.floor((refreshAt - now) / 1000));
  await cachePut(
    TOKEN_KEY,
    new Response(JSON.stringify(state), { headers: { "content-type": "application/json", "cache-control": `max-age=${ttl}` } }),
  );
  return state;
}

/**
 * Returns a usable token. `stale` is a token the caller just saw rejected: it is never returned again.
 * Concurrent callers share one in-flight resolution, so a burst makes a single token request.
 */
export async function getToken(env: Env, stale?: string): Promise<string> {
  if (!hasCredentials(env)) throw new NoCredentialsError();
  const now = Date.now();
  if (valid(mem, now) && mem.token !== stale) return mem.token;
  if (inflight) return inflight;
  inflight = (async () => {
    const cached = await fromCache(Date.now());
    if (cached && cached.token !== stale) {
      mem = cached;
      return cached.token;
    }
    return (await fetchToken(env)).token;
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

export interface OneMapSearchBody {
  found?: number;
  totalNumPages?: number;
  pageNum?: number;
  results?: Record<string, unknown>[];
  error?: unknown;
}

/** Calls OneMap search. Refreshes the token once on 401 or on a 200 body with `error`, then retries once. */
export async function oneMapSearch(env: Env, q: string, page: number): Promise<OneMapSearchBody> {
  let token = await getToken(env);
  for (let attempt = 0; attempt < 2; attempt++) {
    const url = `${SEARCH_URL}?searchVal=${encodeURIComponent(q)}&returnGeom=Y&getAddrDetails=Y&pageNum=${page}`;
    let res: Response;
    try {
      res = await fetch(url, { headers: { authorization: token, accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new UpstreamError("search request failed");
    }
    let expired = res.status === 401;
    if (!expired) {
      if (!res.ok) throw new UpstreamError(`search failed (${res.status})`);
      let body: OneMapSearchBody;
      try {
        body = (await res.json()) as OneMapSearchBody;
      } catch {
        throw new UpstreamError("search returned non-JSON");
      }
      if (body && body.error === undefined) return body;
      expired = true; // 200 with an `error` field is how OneMap reports an expired token
    }
    if (attempt === 0 && expired) token = await getToken(env, token);
  }
  throw new UpstreamError("token rejected after refresh");
}
