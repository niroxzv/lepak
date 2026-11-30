import { cacheGet, cachePut } from "./cache.ts";
import { b64urlDecode } from "./ids.ts";
import { INVISIBLE } from "./validate.ts";

/** Verifies Google Identity Services ID tokens (RS256 JWTs) with WebCrypto. No client secret involved. */
const JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const JWKS_KEY = "https://lepak.internal/google-jwks";
const ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);
const SKEW_S = 60;
const DEFAULT_TTL_S = 3600;
const MAX_TTL_S = 7 * 86400;
const FORCE_REFRESH_GAP_MS = 60_000; // unknown `kid` refetches at most once a minute
const MAX_TOKEN_LEN = 4096;

export class InvalidToken extends Error {}
export class JwksUnavailable extends Error {}

export interface GoogleIdentity {
  sub: string;
  email: string;
  name: string;
  picture: string | null;
}

interface KeySet {
  keys: Map<string, CryptoKey>;
  expiresAt: number;
}

let mem: KeySet | null = null;
let lastForced = 0;

export function resetGoogleKeys(): void {
  mem = null;
  lastForced = 0;
}

async function importSet(jwks: unknown, expiresAt: number): Promise<KeySet> {
  const list = (jwks as { keys?: unknown } | null)?.keys;
  if (!Array.isArray(list)) throw new JwksUnavailable("bad JWKS");
  const keys = new Map<string, CryptoKey>();
  for (const k of list as { kty?: string; kid?: string; alg?: string; n?: string; e?: string }[]) {
    if (!k || k.kty !== "RSA" || typeof k.kid !== "string" || (k.alg !== undefined && k.alg !== "RS256")) continue;
    try {
      const key = await crypto.subtle.importKey(
        "jwk",
        { kty: "RSA", n: k.n, e: k.e, ext: true },
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"],
      );
      keys.set(k.kid, key);
    } catch {
      /* skip unusable keys */
    }
  }
  return { keys, expiresAt };
}

function maxAgeS(res: Response): number {
  const m = /max-age=(\d+)/i.exec(res.headers.get("cache-control") ?? "");
  const n = m ? Number(m[1]) : DEFAULT_TTL_S;
  return Math.min(Math.max(n, 60), MAX_TTL_S);
}

/** Keys from memory, then caches.default, then Google. `force` skips both caches (key rotation). */
async function loadKeys(force: boolean): Promise<KeySet> {
  const now = Date.now();
  if (!force && mem && mem.expiresAt > now) return mem;
  if (!force) {
    const cached = await cacheGet(JWKS_KEY);
    if (cached) {
      try {
        const { jwks, expiresAt } = (await cached.json()) as { jwks: unknown; expiresAt: number };
        if (expiresAt > now) return (mem = await importSet(jwks, expiresAt));
      } catch {
        /* fall through to Google */
      }
    }
  }
  let res: Response;
  try {
    res = await fetch(JWKS_URL, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(5000) });
  } catch {
    throw new JwksUnavailable("JWKS fetch failed");
  }
  if (!res.ok) throw new JwksUnavailable(`JWKS ${res.status}`);
  const ttl = maxAgeS(res);
  const jwks = await res.json().catch(() => null);
  const expiresAt = now + ttl * 1000;
  mem = await importSet(jwks, expiresAt);
  await cachePut(
    JWKS_KEY,
    new Response(JSON.stringify({ jwks, expiresAt }), { headers: { "content-type": "application/json", "cache-control": `max-age=${ttl}` } }),
  );
  return mem;
}

function part(s: string): Record<string, unknown> {
  try {
    const v = JSON.parse(new TextDecoder().decode(b64urlDecode(s))) as unknown;
    if (typeof v === "object" && v !== null && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* below */
  }
  throw new InvalidToken("malformed");
}

/** Throws InvalidToken for anything wrong with the token, JwksUnavailable if Google's keys can't be fetched. */
export async function verifyGoogleIdToken(token: unknown, clientId: string, nowMs = Date.now()): Promise<GoogleIdentity> {
  if (typeof token !== "string" || token.length > MAX_TOKEN_LEN) throw new InvalidToken("malformed");
  const parts = token.split(".");
  if (parts.length !== 3) throw new InvalidToken("malformed");
  const [h, p, sig] = parts as [string, string, string];
  const header = part(h);
  const claims = part(p);
  if (header.alg !== "RS256" || typeof header.kid !== "string") throw new InvalidToken("bad header");

  let key = (await loadKeys(false)).keys.get(header.kid);
  if (!key && nowMs - lastForced > FORCE_REFRESH_GAP_MS) {
    lastForced = nowMs;
    key = (await loadKeys(true)).keys.get(header.kid);
  }
  if (!key) throw new InvalidToken("unknown key");
  let sigBytes: Uint8Array;
  try {
    sigBytes = b64urlDecode(sig);
  } catch {
    throw new InvalidToken("malformed");
  }
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sigBytes, new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new InvalidToken("bad signature");

  const now = nowMs / 1000;
  if (typeof claims.iss !== "string" || !ISSUERS.has(claims.iss)) throw new InvalidToken("bad iss");
  if (claims.aud !== clientId) throw new InvalidToken("bad aud");
  if (typeof claims.exp !== "number" || claims.exp + SKEW_S < now) throw new InvalidToken("expired");
  if (typeof claims.iat !== "number" || claims.iat - SKEW_S > now) throw new InvalidToken("issued in the future");
  if (claims.email_verified !== true && claims.email_verified !== "true") throw new InvalidToken("email not verified");
  if (typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 255) throw new InvalidToken("bad sub");
  if (typeof claims.email !== "string" || !claims.email) throw new InvalidToken("no email");

  const rawName = typeof claims.name === "string" ? claims.name : typeof claims.given_name === "string" ? claims.given_name : "";
  const name = [...rawName.replace(/[\u0000-\u001f\u007f]/g, "").replace(INVISIBLE, "").replace(/\s+/g, " ").trim()].slice(0, 60).join("") || "Lepak user";
  const pic = typeof claims.picture === "string" && claims.picture.startsWith("https://") && claims.picture.length <= 500 ? claims.picture : null;
  return { sub: claims.sub, email: claims.email, name, picture: pic };
}
