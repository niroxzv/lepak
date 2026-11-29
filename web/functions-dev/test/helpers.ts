import { vi } from "vitest";
import { resetOneMapState } from "../../functions/_lib/onemap.ts";
import { resetRateLimits } from "../../functions/_lib/ratelimit.ts";
import type { Env } from "../../functions/_lib/types.ts";

/** In-memory stand-in for caches.default (keyed by URL, honours nothing but put/match). */
export function installFakeCache() {
  const store = new Map<string, Response>();
  const fake = {
    async match(req: Request | string) {
      const r = store.get(typeof req === "string" ? req : req.url);
      return r ? r.clone() : undefined;
    },
    async put(req: Request | string, res: Response) {
      store.set(typeof req === "string" ? req : req.url, res.clone());
    },
  };
  (globalThis as unknown as { caches: unknown }).caches = { default: fake };
  return store;
}

export type Handler = (url: URL, init?: RequestInit) => Response | Promise<Response>;

/** Routes fetch() calls to OneMap mocks; fails loudly on anything unexpected. */
export function mockFetch(handlers: { token?: Handler; search?: Handler }) {
  const calls: { kind: "token" | "search"; url: URL; init?: RequestInit }[] = [];
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname !== "www.onemap.gov.sg") throw new Error(`unexpected fetch to ${url.hostname}`);
    if (url.pathname.endsWith("/auth/post/getToken")) {
      calls.push({ kind: "token", url, init });
      return handlers.token!(url, init);
    }
    if (url.pathname.endsWith("/common/elastic/search")) {
      calls.push({ kind: "search", url, init });
      return handlers.search!(url, init);
    }
    throw new Error(`unexpected path ${url.pathname}`);
  });
  vi.stubGlobal("fetch", fn);
  return { fn, calls, count: (k: "token" | "search") => calls.filter((c) => c.kind === k).length };
}

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export const tokenOk = (token: string, ttlS = 3 * 24 * 3600) =>
  json({ access_token: token, expiry_timestamp: String(Math.floor(Date.now() / 1000) + ttlS) });

export const CREDS: Env = { ONEMAP_EMAIL: "test@example.invalid", ONEMAP_PASSWORD: "test-password" };

export function row(over: Record<string, string> = {}) {
  return {
    SEARCHVAL: "BISHAN MRT STATION",
    BLK_NO: "NIL",
    ROAD_NAME: "BISHAN ROAD",
    BUILDING: "BISHAN MRT STATION (NS17 / CC15)",
    ADDRESS: "200 BISHAN ROAD BISHAN MRT STATION (NS17 / CC15) SINGAPORE 579827",
    POSTAL: "579827",
    LATITUDE: "1.35118",
    LONGITUDE: "103.84826",
    ...over,
  };
}

export const searchBody = (results: unknown[], extra: Record<string, unknown> = {}) =>
  json({ found: results.length, totalNumPages: 1, pageNum: 1, results, ...extra });

export function reset() {
  resetOneMapState();
  resetRateLimits();
  vi.unstubAllGlobals();
  return installFakeCache();
}

/** Calls a Pages Function handler like the runtime does. */
export async function call(
  handler: PagesFunction<Env>,
  path: string,
  env: Env,
  init: RequestInit = {},
): Promise<{ res: Response; pending: Promise<unknown>[] }> {
  const pending: Promise<unknown>[] = [];
  const request = new Request(`https://lepak.test${path}`, { headers: { "cf-connecting-ip": "203.0.113.7" }, ...init });
  const res = await handler({
    request,
    env,
    waitUntil: (p: Promise<unknown>) => void pending.push(p),
    params: {},
    data: {},
    functionPath: path,
    next: async () => new Response("next"),
    passThroughOnException: () => {},
  } as unknown as Parameters<PagesFunction<Env>>[0]);
  await Promise.all(pending); // let cache writes finish, like the runtime does before shutdown
  return { res, pending };
}
