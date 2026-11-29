import { vi } from "vitest";
import { resetGoogleKeys } from "../../functions/_lib/google.ts";
import { b64urlEncode } from "../../functions/_lib/ids.ts";
import type { AuthEnv } from "../../functions/_lib/types.ts";
import { onRequest as google } from "../../functions/api/auth/google.ts";
import { createD1 } from "./d1-shim.ts";
import { reset } from "./helpers.ts";

export const CLIENT_ID = "test-client.apps.googleusercontent.com";
export const ORIGIN = "https://lepak.test";
export const KID = "kid-1";

type Pair = { privateKey: CryptoKey; publicKey: CryptoKey };
const ALG = { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" };

export async function newKeyPair(): Promise<{ pair: Pair; jwk: JsonWebKey }> {
  const pair = (await crypto.subtle.generateKey(ALG, true, ["sign", "verify"])) as Pair;
  return { pair, jwk: (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey };
}

const enc = (o: unknown) => b64urlEncode(new TextEncoder().encode(JSON.stringify(o)));

export async function signJwt(claims: Record<string, unknown>, key: CryptoKey, header: Record<string, unknown> = { alg: "RS256", kid: KID, typ: "JWT" }) {
  const input = `${enc(header)}.${enc(claims)}`;
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(input)));
  return `${input}.${b64urlEncode(sig)}`;
}

export function claims(over: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: "https://accounts.google.com",
    aud: CLIENT_ID,
    sub: "google-sub-1",
    email: "ann@example.invalid",
    email_verified: true,
    name: "Ann Tan",
    picture: "https://lh3.googleusercontent.com/a/ann",
    iat: now,
    exp: now + 3600,
    ...over,
  };
}

/** Stubs fetch: only Google's JWKS URL is allowed. Returns the call counter. */
export function stubJwks(jwk: JsonWebKey, kid = KID) {
  const fn = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.href !== "https://www.googleapis.com/oauth2/v3/certs") throw new Error(`unexpected fetch to ${url.href}`);
    return new Response(JSON.stringify({ keys: [{ ...jwk, kid, alg: "RS256", use: "sig" }] }), {
      headers: { "content-type": "application/json", "cache-control": "public, max-age=21600" },
    });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

export function freshEnv(over: Partial<AuthEnv> = {}) {
  reset();
  resetGoogleKeys();
  const { DB, sqlite } = createD1();
  const env: AuthEnv = { DB, GOOGLE_CLIENT_ID: CLIENT_ID, WRITE_PER_MIN: "1000", ...over };
  return { env, sqlite };
}

export interface ApiOpts {
  body?: unknown;
  cookie?: string;
  origin?: string | null; // default: same origin for writes
  contentType?: string | null; // default: application/json for writes
  params?: Record<string, string>;
  headers?: Record<string, string>;
  base?: string;
}

/** Calls a Pages Function like the runtime does and parses the JSON body. */
export async function api(handler: PagesFunction<AuthEnv>, method: string, path: string, env: AuthEnv, o: ApiOpts = {}) {
  const write = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
  const headers = new Headers({ "cf-connecting-ip": "203.0.113.7", ...o.headers });
  const origin = o.origin === undefined ? (write ? (o.base ?? ORIGIN) : null) : o.origin;
  if (origin) headers.set("origin", origin);
  const type = o.contentType === undefined ? (write ? "application/json" : null) : o.contentType;
  if (type) headers.set("content-type", type);
  if (o.cookie) headers.set("cookie", o.cookie);
  const request = new Request(`${o.base ?? ORIGIN}${path}`, {
    method,
    headers,
    body: o.body === undefined ? undefined : JSON.stringify(o.body),
  });
  const res = await handler({
    request,
    env,
    params: o.params ?? {},
    waitUntil: () => {},
    data: {},
    functionPath: path,
    next: async () => new Response("next"),
    passThroughOnException: () => {},
  } as unknown as Parameters<PagesFunction<AuthEnv>>[0]);
  const text = await res.text();
  const body = (text ? JSON.parse(text) : null) as any;
  return { res, body, text };
}

/** Signs in through POST /api/auth/google and returns the cookie pair and user id. */
export async function login(env: AuthEnv, key: CryptoKey, sub: string, name: string, over: Record<string, unknown> = {}) {
  const credential = await signJwt(claims({ sub, name, email: `${sub}@example.invalid`, ...over }), key);
  const { res, body } = await api(google, "POST", "/api/auth/google", env, { body: { credential } });
  if (res.status !== 200) throw new Error(`login failed ${res.status}`);
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0]!;
  return { cookie, id: body.user.id as string, setCookie: res.headers.get("set-cookie") ?? "" };
}
