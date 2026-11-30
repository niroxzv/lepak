import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiError, HealthResponse, SearchResponse } from "../../../shared/api.ts";
import { onRequest as health } from "../../functions/api/health.ts";
import { onRequest as search } from "../../functions/api/search.ts";
import { resetRateLimits } from "../../functions/_lib/ratelimit.ts";
import { createD1 } from "./d1-shim.ts";
import { CREDS, call, json, mockFetch, reset, row, searchBody, tokenOk } from "./helpers.ts";

let cacheStore: Map<string, Response>;
beforeEach(() => {
  cacheStore = reset();
});

const get = (q: string, env = CREDS, extra = "") => call(search, `/api/search?q=${encodeURIComponent(q)}${extra}`, env);

describe("token manager", () => {
  it("fetches the token lazily on first search and reuses it", async () => {
    const m = mockFetch({ token: () => tokenOk("T1"), search: () => searchBody([row()]) });
    expect(m.count("token")).toBe(0);
    await get("bishan");
    await get("tampines"); // different query, so no result cache hit
    expect(m.count("token")).toBe(1);
    expect(m.count("search")).toBe(2);
    expect(new Headers(m.calls[1]!.init?.headers).get("authorization")).toBe("T1");
  });

  it("refreshes once on HTTP 401 and retries", async () => {
    let first = true;
    const m = mockFetch({
      token: () => tokenOk(first ? "OLD" : "NEW"),
      search: (_u, init) => {
        const auth = new Headers(init?.headers).get("authorization");
        if (auth === "OLD") {
          first = false;
          return json({ message: "Unauthorized" }, 401);
        }
        return searchBody([row()]);
      },
    });
    const { res } = await get("bishan");
    expect(res.status).toBe(200);
    expect(m.count("token")).toBe(2);
    expect(m.count("search")).toBe(2);
  });

  it("refreshes once on a 200 body with an error field (expired token)", async () => {
    let n = 0;
    const m = mockFetch({
      token: () => tokenOk(`T${++n}`),
      search: (_u, init) =>
        new Headers(init?.headers).get("authorization") === "T1" ? json({ error: "Token has expired", results: [] }) : searchBody([row()]),
    });
    const { res } = await get("bishan");
    expect(res.status).toBe(200);
    expect(((await res.json()) as SearchResponse).results).toHaveLength(1);
    expect(m.count("token")).toBe(2);
  });

  it("gives up with 502 when the retry is also rejected (one retry only)", async () => {
    const m = mockFetch({ token: () => tokenOk("T"), search: () => json({ message: "Unauthorized" }, 401) });
    const { res } = await get("bishan");
    expect(res.status).toBe(502);
    expect(((await res.json()) as ApiError).error.code).toBe("upstream");
    expect(m.count("search")).toBe(2);
  });

  it("concurrent requests make one token fetch", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const m = mockFetch({
      token: async () => {
        await gate;
        return tokenOk("T1");
      },
      search: () => searchBody([row()]),
    });
    const all = Promise.all(["aa", "bb", "cc", "dd", "ee"].map((q) => get(q)));
    await vi.waitFor(() => expect(m.count("token")).toBe(1));
    release();
    const out = await all;
    expect(out.every((o) => o.res.status === 200)).toBe(true);
    expect(m.count("token")).toBe(1);
  });

  it("concurrent 401s on one stale token trigger a single refresh", async () => {
    let n = 0;
    const m = mockFetch({
      token: () => tokenOk(`T${++n}`),
      search: (_u, init) => (new Headers(init?.headers).get("authorization") === "T1" ? json({}, 401) : searchBody([row()])),
    });
    // Warm up: the isolate now holds T1, which the mock rejects from here on.
    await get("warm"); // T1 -> 401 -> refresh -> T2 (2 token calls so far)
    expect(m.count("token")).toBe(2);
    const { resetOneMapState } = await import("../../functions/_lib/onemap.ts");
    resetOneMapState();
    cacheStore.clear();
    n = 0; // next token handed out is T1 again (stale), then T2
    const out = await Promise.all(["x1", "x2", "x3"].map((q) => get(q)));
    expect(out.every((o) => o.res.status === 200)).toBe(true);
    expect(m.count("token") - 2).toBe(2); // one initial fetch (T1) + ONE refresh shared by all three
  });

  it("reuses the token from the Cache API in a fresh isolate", async () => {
    const m = mockFetch({ token: () => tokenOk("T1"), search: () => searchBody([row()]) });
    await get("bishan");
    const { resetOneMapState } = await import("../../functions/_lib/onemap.ts");
    resetOneMapState(); // simulate a new isolate; Cache API copy survives
    await get("tampines");
    expect(m.count("token")).toBe(1);
  });
});

describe("normalisation", () => {
  it("uses the building name, title-cased, and keeps a valid postal", async () => {
    mockFetch({ token: () => tokenOk("T"), search: () => searchBody([row()]) });
    const body = (await (await get("bishan")).res.json()) as SearchResponse;
    expect(body.results[0]).toEqual({
      label: "Bishan MRT Station (NS17 / CC15)",
      sub: "200 Bishan Road Bishan MRT Station (NS17 / CC15) Singapore 579827",
      postal: "579827",
      lat: 1.35118,
      lon: 103.84826,
    });
  });

  it("NIL building falls back to 'Blk <no> <road>'; NIL postal becomes null", async () => {
    mockFetch({
      token: () => tokenOk("T"),
      search: () =>
        searchBody([
          row({ BUILDING: "NIL", BLK_NO: "123", ROAD_NAME: "BISHAN STREET 12", ADDRESS: "123 BISHAN STREET 12 SINGAPORE 570123", POSTAL: "NIL" }),
        ]),
    });
    const body = (await (await get("123 bishan")).res.json()) as SearchResponse;
    expect(body.results[0]!.label).toBe("Blk 123 Bishan Street 12");
    expect(body.results[0]!.sub).toBe("123 Bishan Street 12 Singapore 570123");
    expect(body.results[0]!.postal).toBeNull();
  });

  it("drops results outside Singapore or with bad coordinates", async () => {
    mockFetch({
      token: () => tokenOk("T"),
      search: () =>
        searchBody([
          row({ LATITUDE: "1.5500", LONGITUDE: "103.8000", BUILDING: "JOHOR-ISH" }),
          row({ LATITUDE: "abc", BUILDING: "BROKEN" }),
          row({ BUILDING: "KEEP ME" }),
        ]),
    });
    const body = (await (await get("anything")).res.json()) as SearchResponse;
    expect(body.results.map((r) => r.label)).toEqual(["Keep Me"]);
  });

  it("caps results at 10, echoes the normalised query, reports totalPages", async () => {
    mockFetch({ token: () => tokenOk("T"), search: () => searchBody(Array.from({ length: 15 }, (_, i) => row({ BUILDING: `B${i}` })), { totalNumPages: 3 }) });
    const body = (await (await get("  BiShan   MRT ", CREDS, "&page=2")).res.json()) as SearchResponse;
    expect(body).toMatchObject({ query: "bishan mrt", page: 2, totalPages: 3 });
    expect(body.results).toHaveLength(10);
  });
});

describe("validation", () => {
  it.each([["", "missing"], ["a", "too short"], ["x".repeat(81), "too long"], ["  a  ", "short after trim"]])("400 for q=%j (%s)", async (q) => {
    const m = mockFetch({ token: () => tokenOk("T"), search: () => searchBody([]) });
    const { res } = await get(q);
    expect(res.status).toBe(400);
    expect(((await res.json()) as ApiError).error.code).toBe("bad_query");
    expect(m.fn).not.toHaveBeenCalled();
  });

  it.each(["0", "-1", "abc", "51", "1.5"])("400 for page=%s", async (p) => {
    mockFetch({ token: () => tokenOk("T"), search: () => searchBody([]) });
    expect((await get("bishan", CREDS, `&page=${p}`)).res.status).toBe(400);
  });

  it("accepts an 80 char query and a missing page", async () => {
    mockFetch({ token: () => tokenOk("T"), search: () => searchBody([row()]) });
    expect((await get("x".repeat(80))).res.status).toBe(200);
  });
});

describe("rate limit", () => {
  it("429 with Retry-After once the per-IP limit is hit", async () => {
    mockFetch({ token: () => tokenOk("T"), search: () => searchBody([row()]) });
    const env = { ...CREDS, RATE_PER_MIN: "3" };
    for (let i = 0; i < 3; i++) expect((await get(`q${i}x`, env)).res.status).toBe(200);
    const { res } = await get("q9x", env);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(((await res.json()) as ApiError).error.code).toBe("rate_limited");
  });

  it("global limit applies to upstream calls but not to cache hits", async () => {
    const m = mockFetch({ token: () => tokenOk("T"), search: () => searchBody([row()]) });
    const env = { ...CREDS, GLOBAL_PER_MIN: "2", RATE_PER_MIN: "100" };
    expect((await get("one1", env)).res.status).toBe(200);
    expect((await get("two2", env)).res.status).toBe(200);
    const blocked = await get("three", env);
    expect(blocked.res.status).toBe(429);
    expect(blocked.res.headers.get("retry-after")).toBeTruthy();
    expect((await get("one1", env)).res.status).toBe(200); // cached
    expect(m.count("search")).toBe(2);
  });
});

describe("cache", () => {
  it("a second identical (case/space-insensitive) query skips upstream and carries Cache-Control", async () => {
    const m = mockFetch({ token: () => tokenOk("T"), search: () => searchBody([row()]) });
    const a = await get("Bishan MRT");
    expect(a.res.headers.get("cache-control")).toBe("public, max-age=86400");
    expect(a.res.headers.get("x-lepak-cache")).toBe("MISS");
    const b = await get("  bishan   mrt ");
    expect(b.res.headers.get("x-lepak-cache")).toBe("HIT");
    expect(b.res.headers.get("cache-control")).toBe("public, max-age=86400");
    expect(await b.res.json()).toEqual(await a.res.json());
    expect(m.count("search")).toBe(1);
  });

  it("pages are cached separately; errors are never cached", async () => {
    let fail = true;
    const m = mockFetch({ token: () => tokenOk("T"), search: () => (fail ? json({}, 500) : searchBody([row()])) });
    expect((await get("bishan")).res.status).toBe(502);
    fail = false;
    expect((await get("bishan")).res.status).toBe(200);
    expect((await get("bishan", CREDS, "&page=2")).res.status).toBe(200);
    expect(m.count("search")).toBe(3);
    const keys = [...cacheStore.keys()].filter((k) => k.includes("/search?"));
    expect(keys).toHaveLength(2);
  });

  it("honours CACHE_TTL_S", async () => {
    mockFetch({ token: () => tokenOk("T"), search: () => searchBody([row()]) });
    const { res } = await get("bishan", { ...CREDS, CACHE_TTL_S: "60" });
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
  });
});

describe("credentials, CORS, methods", () => {
  it("search without credentials is 503 no_credentials", async () => {
    const m = mockFetch({});
    const { res } = await get("bishan", {});
    expect(res.status).toBe(503);
    expect(((await res.json()) as ApiError).error.code).toBe("no_credentials");
    expect(m.fn).not.toHaveBeenCalled();
  });

  it("502 upstream when the token request is rejected, and health then says token_error", async () => {
    mockFetch({ token: () => json({ message: "bad" }, 401) });
    expect((await get("bishan")).res.status).toBe(502);
    const h = (await (await call(health, "/api/health", CREDS)).res.json()) as HealthResponse;
    expect(h.onemap).toBe("token_error");
  });

  it("adds CORS only for allowed origins", async () => {
    mockFetch({ token: () => tokenOk("T"), search: () => searchBody([row()]) });
    const env = { ...CREDS, ALLOWED_ORIGINS: "http://localhost:5173, http://localhost:4173" };
    const ok = await call(search, "/api/search?q=bishan", env, { headers: { origin: "http://localhost:5173", "cf-connecting-ip": "1.1.1.1" } });
    expect(ok.res.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
    const bad = await call(search, "/api/search?q=bishan", env, { headers: { origin: "https://evil.example", "cf-connecting-ip": "1.1.1.1" } });
    expect(bad.res.headers.get("access-control-allow-origin")).toBeNull();
    const pre = await call(search, "/api/search", env, { method: "OPTIONS", headers: { origin: "http://localhost:5173" } });
    expect(pre.res.status).toBe(204);
    expect(pre.res.headers.get("access-control-allow-methods")).toBe("GET, OPTIONS");
  });

  it("rejects POST", async () => {
    mockFetch({});
    expect((await call(search, "/api/search?q=bishan", CREDS, { method: "POST" })).res.status).toBe(405);
  });
});

describe("logging and secrets", () => {
  it("never logs, and never leaks credentials or the token into responses", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((k) => vi.spyOn(console, k));
    mockFetch({ token: () => tokenOk("SECRET-TOKEN-123"), search: () => searchBody([row()]) });
    const { res } = await get("private query text");
    const text = await res.text();
    expect(text).not.toContain("SECRET-TOKEN-123");
    expect(text).not.toContain(CREDS.ONEMAP_PASSWORD!);
    for (const [k, v] of res.headers) expect(`${k}${v}`).not.toContain("SECRET-TOKEN-123");
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    spies.forEach((s) => s.mockRestore());
  });
});

describe("/api/health", () => {
  it("is no_credentials without env, and never calls OneMap", async () => {
    const m = mockFetch({});
    const { res } = await call(health, "/api/health", {});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, version: "0.1.0", onemap: "no_credentials" });
    expect(m.fn).not.toHaveBeenCalled();
  });

  it("is ok when credentials are set, without calling OneMap", async () => {
    const m = mockFetch({});
    const { res } = await call(health, "/api/health", CREDS);
    expect(((await res.json()) as HealthResponse).onemap).toBe("ok");
    expect(m.fn).not.toHaveBeenCalled();
  });

  it("treats an empty password as no credentials", async () => {
    const { res } = await call(health, "/api/health", { ONEMAP_EMAIL: "a@b.invalid", ONEMAP_PASSWORD: "" });
    expect(((await res.json()) as HealthResponse).onemap).toBe("no_credentials");
  });

  describe("shared limit (D1)", () => {
    it("cache-busting searches can't slip past by landing on fresh isolates", async () => {
      mockFetch({ token: () => tokenOk("T1"), search: () => searchBody([row()]) });
      const env = { ...CREDS, DB: createD1().DB, RATE_PER_MIN: "2" };
      for (const q of ["aa1", "bb2"]) {
        resetRateLimits();
        expect((await get(q, env)).res.status).toBe(200);
      }
      resetRateLimits();
      expect((await get("cc3", env)).res.status).toBe(429);
      resetRateLimits();
      expect((await get("aa1", env)).res.status).toBe(200); // cache hits cost no quota
    });
  });
});
