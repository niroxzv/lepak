import { describe, expect, it } from "vitest";
import type { SearchResponse } from "../../../shared/api.ts";
import { onRequest as search } from "../../functions/api/search.ts";
import { call } from "./helpers.ts";

// Live smoke test against the real OneMap. Skipped unless ONEMAP_EMAIL (and ONEMAP_PASSWORD) are in the
// environment. Do not run it in CI. Run: ONEMAP_EMAIL=... ONEMAP_PASSWORD=... npx vitest run test/live-smoke
const env = (globalThis as unknown as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const live = Boolean(env.ONEMAP_EMAIL && env.ONEMAP_PASSWORD);

describe.skipIf(!live)("live OneMap smoke", () => {
  it("finds Bishan MRT by name and a postal code", async () => {
    const cache = new Map<string, Response>();
    (globalThis as unknown as { caches: unknown }).caches = {
      default: {
        match: async (r: Request) => cache.get(r.url)?.clone(),
        put: async (r: Request, res: Response) => void cache.set(r.url, res.clone()),
      },
    };
    const e = { ONEMAP_EMAIL: env.ONEMAP_EMAIL, ONEMAP_PASSWORD: env.ONEMAP_PASSWORD };
    const byName = (await (await call(search, "/api/search?q=bishan%20mrt", e)).res.json()) as SearchResponse;
    expect(byName.results.length).toBeGreaterThan(0);
    const byPostal = (await (await call(search, "/api/search?q=579827", e)).res.json()) as SearchResponse;
    expect(byPostal.results.length).toBeGreaterThan(0);
  });
});
