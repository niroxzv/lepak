/**
 * Best-effort fixed-window limiter, per isolate.
 * Cloudflare's Rate Limiting binding is NOT listed among Pages Functions bindings (see README), so this is
 * the fallback. Limits are therefore approximate: each isolate counts on its own.
 */
interface Bucket { start: number; count: number }
const WINDOW_MS = 60_000;
const MAX_KEYS = 5000;
const buckets = new Map<string, Bucket>();

export interface LimitResult { ok: boolean; retryAfterS: number }

export function hit(key: string, limit: number, now = Date.now()): LimitResult {
  if (buckets.size > MAX_KEYS) {
    for (const [k, b] of buckets) if (now - b.start >= WINDOW_MS) buckets.delete(k);
    if (buckets.size > MAX_KEYS) buckets.clear(); // under attack: reset rather than grow without bound
  }
  let b = buckets.get(key);
  if (!b || now - b.start >= WINDOW_MS) {
    b = { start: now, count: 0 };
    buckets.set(key, b);
  }
  if (b.count >= limit) return { ok: false, retryAfterS: Math.max(1, Math.ceil((b.start + WINDOW_MS - now) / 1000)) };
  b.count++;
  return { ok: true, retryAfterS: 0 };
}

export function resetRateLimits(): void {
  buckets.clear();
}
