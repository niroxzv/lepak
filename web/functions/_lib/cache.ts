/** Thin wrapper over the Workers Cache API (caches.default). Keys are internal URLs, never sent to clients. */
const ORIGIN = "https://lepak.internal";

export function searchKey(q: string, page: number): string {
  return `${ORIGIN}/search?q=${encodeURIComponent(q)}&page=${page}`;
}

export async function cacheGet(key: string): Promise<Response | undefined> {
  try {
    return await caches.default.match(new Request(key));
  } catch {
    return undefined; // the cache is an optimisation; never fail a request over it
  }
}

export async function cachePut(key: string, res: Response): Promise<void> {
  try {
    await caches.default.put(new Request(key), res);
  } catch {
    /* ignore */
  }
}

export const TOKEN_KEY = `${ORIGIN}/onemap-token`;
