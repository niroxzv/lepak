import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AuthEnv } from "../../functions/_lib/types.ts";
import { onRequest as google } from "../../functions/api/auth/google.ts";
import { onRequest as logout } from "../../functions/api/auth/logout.ts";
import { onRequest as friendDelete } from "../../functions/api/friends/[id].ts";
import { onRequest as accept } from "../../functions/api/friends/accept.ts";
import { onRequest as friendCode } from "../../functions/api/friends/code.ts";
import { onRequest as friends } from "../../functions/api/friends/index.ts";
import { onRequest as group } from "../../functions/api/groups/[id]/index.ts";
import { onRequest as rotate } from "../../functions/api/groups/[id]/rotate-code.ts";
import { onRequest as groups } from "../../functions/api/groups/index.ts";
import { onRequest as guest } from "../../functions/api/join/[code]/[memberId].ts";
import { onRequest as join } from "../../functions/api/join/[code]/index.ts";
import { onRequest as home } from "../../functions/api/me/home.ts";
import { onRequest as me } from "../../functions/api/me/index.ts";
import { resetRateLimits } from "../../functions/_lib/ratelimit.ts";
import { text } from "../../functions/_lib/validate.ts";
import { api, claims, freshEnv, KID, login, newKeyPair, signJwt, stubJwks } from "./auth-helpers.ts";

type DB = ReturnType<typeof freshEnv>["sqlite"];
let key: CryptoKey;
let jwk: JsonWebKey;
let other: CryptoKey;
let env: AuthEnv;
let sqlite: DB;
let jwks: ReturnType<typeof stubJwks>;

beforeAll(async () => {
  const a = await newKeyPair();
  key = a.pair.privateKey;
  jwk = a.jwk;
  other = (await newKeyPair()).pair.privateKey;
});

beforeEach(() => {
  ({ env, sqlite } = freshEnv());
  jwks = stubJwks(jwk);
});

const signIn = (credential: string, e = env) => api(google, "POST", "/api/auth/google", e, { body: { credential } });
const P = (lat = 1.35, lon = 103.85) => ({ label: "Bishan MRT", lat, lon });
const member = (name: string, over: Record<string, unknown> = {}) => ({ name, ...P(), ...over });

describe("Google ID token verification", () => {
  it("accepts a valid token, sets the session cookie, and never returns the email", async () => {
    const { res, body, text } = await signIn(await signJwt(claims(), key));
    expect(res.status).toBe(200);
    expect(body).toEqual({ user: { id: expect.any(String), name: "Ann Tan", picture: "https://lh3.googleusercontent.com/a/ann" }, home: null });
    expect(text).not.toContain("example.invalid");
    const c = res.headers.get("set-cookie")!;
    expect(c).toMatch(/^lepak_session=[A-Za-z0-9_-]{43}; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=2592000$/);
  });

  it("upserts by sub: same user id on a second sign-in, profile refreshed", async () => {
    const a = await signIn(await signJwt(claims(), key));
    const b = await signIn(await signJwt(claims({ name: "Ann T." }), key));
    expect(b.body.user.id).toBe(a.body.user.id);
    expect(b.body.user.name).toBe("Ann T.");
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM users").get()!.n).toBe(1);
  });

  it("caches the JWKS (one fetch for several sign-ins)", async () => {
    await signIn(await signJwt(claims(), key));
    await signIn(await signJwt(claims(), key));
    expect(jwks).toHaveBeenCalledTimes(1);
  });

  it("refetches once for an unknown kid, then rejects", async () => {
    const t = await signJwt(claims(), key, { alg: "RS256", kid: "rotated" });
    expect((await signIn(t)).res.status).toBe(401);
    expect(jwks).toHaveBeenCalledTimes(2);
    expect((await signIn(t)).res.status).toBe(401);
    expect(jwks).toHaveBeenCalledTimes(2); // forced refresh is throttled
  });

  const now = () => Math.floor(Date.now() / 1000);
  it.each([
    ["wrong signing key", async () => signJwt(claims(), other)],
    ["wrong audience", async () => signJwt(claims({ aud: "someone-else" }), key)],
    ["wrong issuer", async () => signJwt(claims({ iss: "https://evil.example" }), key)],
    ["expired beyond skew", async () => signJwt(claims({ exp: now() - 120 }), key)],
    ["issued in the future", async () => signJwt(claims({ iat: now() + 120 }), key)],
    ["unverified email", async () => signJwt(claims({ email_verified: false }), key)],
    ["alg none", async () => signJwt(claims(), key, { alg: "none", kid: KID })],
    ["HS256 header", async () => signJwt(claims(), key, { alg: "HS256", kid: KID })],
    ["tampered payload", async () => {
      const [h, , s] = (await signJwt(claims(), key)).split(".");
      return `${h}.${btoa(JSON.stringify(claims({ sub: "admin" }))).replace(/=+$/, "")}.${s}`;
    }],
    ["garbage", async () => "not.a.jwt"],
  ])("rejects %s with 401", async (_n, make) => {
    const { res, body } = await signIn(await make());
    expect(res.status).toBe(401);
    expect(body.error.code).toBe("unauthorized");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("allows 60 s of clock skew on exp", async () => {
    expect((await signIn(await signJwt(claims({ exp: now() - 30 }), key))).res.status).toBe(200);
  });

  it("503 when GOOGLE_CLIENT_ID is not set", async () => {
    const e = { ...env, GOOGLE_CLIENT_ID: undefined };
    const { res, body } = await signIn(await signJwt(claims(), key), e);
    expect(res.status).toBe(503);
    expect(body.error.code).toBe("not_configured");
  });
});

describe("sessions", () => {
  it("GET /api/me works with the cookie and is 401 without", async () => {
    const a = await login(env, key, "s1", "Ann");
    expect((await api(me, "GET", "/api/me", env, { cookie: a.cookie })).body.user.name).toBe("Ann");
    const anon = await api(me, "GET", "/api/me", env);
    expect(anon.res.status).toBe(401);
    expect(anon.body.error.code).toBe("unauthorized");
  });

  it("stores only a hash of the token", async () => {
    const a = await login(env, key, "s1", "Ann");
    const token = a.cookie.split("=")[1]!;
    const row = sqlite.prepare("SELECT token_hash FROM sessions").get()!;
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.token_hash).not.toContain(token);
  });

  it("logout deletes the session and clears the cookie", async () => {
    const a = await login(env, key, "s1", "Ann");
    const out = await api(logout, "POST", "/api/auth/logout", env, { cookie: a.cookie });
    expect(out.body).toEqual({ ok: true });
    expect(out.res.headers.get("set-cookie")).toMatch(/^lepak_session=; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=0$/);
    expect((await api(me, "GET", "/api/me", env, { cookie: a.cookie })).res.status).toBe(401);
  });

  it("DELETE /api/me removes the account, its sessions and its groups", async () => {
    const a = await login(env, key, "s1", "Ann");
    const out = await api(me, "DELETE", "/api/me", env, { cookie: a.cookie, body: {} });
    expect(out.body).toEqual({ ok: true });
    expect(out.res.headers.get("set-cookie")).toMatch(/Max-Age=0/);
    expect((await api(me, "GET", "/api/me", env, { cookie: a.cookie })).res.status).toBe(401);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM users").get()!.n).toBe(0);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM sessions").get()!.n).toBe(0);
  });

  it("expired sessions are rejected and swept on the next sign-in", async () => {
    const a = await login(env, key, "s1", "Ann");
    sqlite.exec("UPDATE sessions SET expires_at = 1");
    expect((await api(me, "GET", "/api/me", env, { cookie: a.cookie })).res.status).toBe(401);
    await login(env, key, "s2", "Ben");
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM sessions").get()!.n).toBe(1);
  });

  it("drops Secure only on http://localhost", async () => {
    const credential = await signJwt(claims(), key);
    const { res } = await api(google, "POST", "/api/auth/google", env, { body: { credential }, base: "http://localhost:8788" });
    expect(res.headers.get("set-cookie")).toContain("HttpOnly; SameSite=Lax");
    expect(res.headers.get("set-cookie")).not.toContain("Secure");
  });

  it("PUT /api/me/home sets, validates and clears the home", async () => {
    const a = await login(env, key, "s1", "Ann");
    const set = await api(home, "PUT", "/api/me/home", env, { cookie: a.cookie, body: P() });
    expect(set.body.home).toEqual(P());
    expect((await api(me, "GET", "/api/me", env, { cookie: a.cookie })).body.home).toEqual(P());
    expect((await api(home, "PUT", "/api/me/home", env, { cookie: a.cookie, body: P(1.6, 103.85) })).res.status).toBe(400);
    expect((await api(home, "PUT", "/api/me/home", env, { cookie: a.cookie, body: null })).body.home).toBeNull();
  });
});

describe("CSRF guard and write limits", () => {
  const create = (o: Parameters<typeof api>[4], e = env) => api(groups, "POST", "/api/groups", e, { body: { kinds: ["mall"], members: [] }, ...o });

  it("refuses a missing or foreign Origin with 403 bad_origin", async () => {
    const a = await login(env, key, "s1", "Ann");
    for (const origin of [null, "https://evil.example"]) {
      const { res, body } = await create({ cookie: a.cookie, origin });
      expect(res.status).toBe(403);
      expect(body.error.code).toBe("bad_origin");
    }
  });

  it("refuses non-JSON content types with 415 (form posts can't be forged)", async () => {
    const a = await login(env, key, "s1", "Ann");
    for (const contentType of [null, "text/plain", "application/x-www-form-urlencoded"]) {
      const { res, body } = await create({ cookie: a.cookie, contentType });
      expect(res.status).toBe(415);
      expect(body.error.code).toBe("unsupported_media_type");
    }
  });

  it("accepts an ALLOWED_ORIGINS dev origin with credentialed CORS", async () => {
    const e = { ...env, ALLOWED_ORIGINS: "http://localhost:5173" };
    const a = await login(e, key, "s1", "Ann");
    const { res } = await create({ cookie: a.cookie, origin: "http://localhost:5173" }, e);
    expect(res.status).toBe(201);
    expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
    expect(res.headers.get("access-control-allow-credentials")).toBe("true");
  });

  it("rate-limits writes per client", async () => {
    const e = { ...env, WRITE_PER_MIN: "3" };
    const a = await login(e, key, "s1", "Ann"); // 1
    expect((await create({ cookie: a.cookie }, e)).res.status).toBe(201); // 2
    expect((await create({ cookie: a.cookie }, e)).res.status).toBe(201); // 3
    const { res, body } = await create({ cookie: a.cookie }, e);
    expect(res.status).toBe(429);
    expect(body.error.code).toBe("rate_limited");
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("the write limit holds across isolates (shared in D1)", async () => {
    const e = { ...env, WRITE_PER_MIN: "3" };
    const a = await login(e, key, "s1", "Ann"); // 1
    resetRateLimits(); // each request lands on a fresh isolate
    expect((await create({ cookie: a.cookie }, e)).res.status).toBe(201); // 2
    resetRateLimits();
    expect((await create({ cookie: a.cookie }, e)).res.status).toBe(201); // 3
    resetRateLimits();
    expect((await create({ cookie: a.cookie }, e)).res.status).toBe(429);
  });

  it("405 for an unsupported method", async () => {
    const { res, body } = await api(me, "PATCH", "/api/me", env);
    expect(res.status).toBe(405);
    expect(body.error.code).toBe("method_not_allowed");
  });
});

describe("groups", () => {
  it("creates, lists, reads, updates, rotates and deletes (owner only)", async () => {
    const a = await login(env, key, "s1", "Ann");
    const b = await login(env, key, "s2", "Ben");
    const made = await api(groups, "POST", "/api/groups", env, {
      cookie: a.cookie,
      body: { name: "  Friday   dinner ", kinds: ["mall", "cafe", "mall"], members: [member("Ann", { userId: a.id }), member("Cal")] },
    });
    expect(made.res.status).toBe(201);
    const g = made.body;
    expect(g.id).toMatch(/^[0-9A-Za-z]{10}$/);
    expect(g.guestCode).toMatch(/^[0-9A-Za-z]{12}$/);
    expect(g.name).toBe("Friday dinner");
    expect(g.kinds).toEqual(["mall", "cafe"]);
    expect(g.members.map((m: { name: string; source: string; userId: string | null }) => [m.name, m.source, m.userId])).toEqual([
      ["Ann", "owner", a.id],
      ["Cal", "owner", null],
    ]);

    const list = await api(groups, "GET", "/api/groups", env, { cookie: a.cookie });
    expect(list.body).toEqual([{ id: g.id, name: "Friday dinner", kinds: ["mall", "cafe"], memberCount: 2, updatedAt: g.updatedAt }]);
    expect((await api(groups, "GET", "/api/groups", env, { cookie: b.cookie })).body).toEqual([]);
    expect((await api(group, "GET", `/api/groups/${g.id}`, env, { cookie: a.cookie, params: { id: g.id } })).body).toEqual(g);

    // other users: 404 for everything
    const p = { id: g.id };
    expect((await api(group, "GET", "/x", env, { cookie: b.cookie, params: p })).res.status).toBe(404);
    expect((await api(group, "PATCH", "/x", env, { cookie: b.cookie, params: p, body: { name: "mine" } })).res.status).toBe(404);
    expect((await api(group, "DELETE", "/x", env, { cookie: b.cookie, params: p })).res.status).toBe(404);
    expect((await api(rotate, "POST", "/x", env, { cookie: b.cookie, params: p })).res.status).toBe(404);
    expect((await api(group, "GET", "/x", env, { params: p })).res.status).toBe(401);

    // PATCH: replace members, keeping Cal's id
    const cal = g.members[1];
    const upd = await api(group, "PATCH", "/x", env, {
      cookie: a.cookie,
      params: p,
      body: { name: "Sat brunch", members: [{ id: cal.id, ...member("Cal", { label: "Tampines", lat: 1.353, lon: 103.945 }) }, member("Dee")] },
    });
    expect(upd.res.status).toBe(200);
    expect(upd.body.name).toBe("Sat brunch");
    expect(upd.body.kinds).toEqual(["mall", "cafe"]);
    expect(upd.body.members.map((m: { id: string; name: string; label: string }) => [m.name, m.label])).toEqual([
      ["Cal", "Tampines"],
      ["Dee", "Bishan MRT"],
    ]);
    expect(upd.body.members[0].id).toBe(cal.id);
    expect((await api(group, "PATCH", "/x", env, { cookie: a.cookie, params: p, body: { members: [{ id: "zzzzzzzzzz", ...member("X") }] } })).res.status).toBe(400);

    // rotate
    const rot = await api(rotate, "POST", "/x", env, { cookie: a.cookie, params: p });
    expect(rot.body.guestCode).not.toBe(g.guestCode);
    expect((await api(join, "GET", "/x", env, { params: { code: g.guestCode } })).res.status).toBe(404);
    expect((await api(join, "GET", "/x", env, { params: { code: rot.body.guestCode } })).res.status).toBe(200);

    // delete cascades to members
    expect((await api(group, "DELETE", "/x", env, { cookie: a.cookie, params: p })).body).toEqual({ ok: true });
    expect((await api(group, "GET", "/x", env, { cookie: a.cookie, params: p })).res.status).toBe(404);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM members").get()!.n).toBe(0);
  });

  it.each([
    ["unknown kind", { kinds: ["bar"], members: [] }],
    ["empty kinds", { kinds: [], members: [] }],
    ["name over 40", { name: "x".repeat(41), kinds: ["mall"], members: [] }],
    ["member name over 14", { kinds: ["mall"], members: [member("x".repeat(15))] }],
    ["label over 80", { kinds: ["mall"], members: [member("A", { label: "x".repeat(81) })] }],
    ["lat outside Singapore", { kinds: ["mall"], members: [member("A", { lat: 1.5 })] }],
    ["lon outside Singapore", { kinds: ["mall"], members: [member("A", { lon: 103.5 })] }],
    ["lat as string", { kinds: ["mall"], members: [member("A", { lat: "1.35" })] }],
    ["userId not a friend", { kinds: ["mall"], members: [member("A", { userId: "nobody0000" })] }],
  ])("400 for %s", async (_n, body) => {
    const a = await login(env, key, "s1", "Ann");
    const { res, body: out } = await api(groups, "POST", "/api/groups", env, { cookie: a.cookie, body });
    expect(res.status).toBe(400);
    expect(out.error.code).toBe("bad_request");
  });

  it("caps members at 6 and groups at 50", async () => {
    const a = await login(env, key, "s1", "Ann");
    const seven = Array.from({ length: 7 }, (_, i) => member(`M${i}`));
    const r = await api(groups, "POST", "/api/groups", env, { cookie: a.cookie, body: { kinds: ["mall"], members: seven } });
    expect(r.res.status).toBe(409);
    expect(r.body.error.code).toBe("group_full");

    for (let i = 0; i < 50; i++) {
      sqlite.prepare("INSERT INTO groups (id, owner_id, name, kinds, guest_code, created_at, updated_at) VALUES (?, ?, 'g', '[\"mall\"]', ?, 1, 1)").run(`g${String(i).padStart(9, "0")}`, a.id, `c${String(i).padStart(11, "0")}`);
    }
    const full = await api(groups, "POST", "/api/groups", env, { cookie: a.cookie, body: { kinds: ["mall"], members: [] } });
    expect(full.res.status).toBe(409);
    expect(full.body.error.code).toBe("too_many_groups");
  });
});

describe("guest links", () => {
  async function setup(n = 2) {
    const a = await login(env, key, "s1", "Ann");
    const members = Array.from({ length: n }, (_, i) => member(`M${i}`, { lat: 1.3 + i / 100 }));
    const g = (await api(groups, "POST", "/api/groups", env, { cookie: a.cookie, body: { name: "Lunch", kinds: ["hawker"], members } })).body;
    return { a, g, code: { code: g.guestCode as string } };
  }

  it("shows names only, joins, updates and leaves with the member token", async () => {
    const { a, g, code } = await setup();
    const info = await api(join, "GET", "/x", env, { params: code });
    expect(info.body).toEqual({ groupName: "Lunch", ownerName: "Ann", members: [{ name: "M0" }, { name: "M1" }], full: false });
    expect(info.text).not.toMatch(/lat|lon|label|Bishan/);

    const joined = await api(join, "POST", "/x", env, { params: code, body: { name: "Gus", label: "Jurong East", lat: 1.333, lon: 103.742 } });
    expect(joined.res.status).toBe(201);
    const { memberId, memberToken } = joined.body;
    expect(memberToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sqlite.prepare("SELECT guest_token_hash AS h FROM members WHERE id = ?").get(memberId)!.h).not.toBe(memberToken);

    const owner = await api(group, "GET", "/x", env, { cookie: a.cookie, params: { id: g.id } });
    expect(owner.body.members[2]).toEqual({ id: memberId, name: "Gus", label: "Jurong East", lat: 1.333, lon: 103.742, userId: null, source: "guest" });

    const target = { ...code, memberId };
    const upd = { name: "Gus L", label: "Clementi", lat: 1.315, lon: 103.765 };
    expect((await api(guest, "PUT", "/x", env, { params: target, body: upd })).res.status).toBe(404); // no token
    expect((await api(guest, "PUT", "/x", env, { params: target, body: upd, headers: { "x-member-token": "A".repeat(43) } })).res.status).toBe(404);
    const ok = await api(guest, "PUT", "/x", env, { params: target, body: upd, headers: { "x-member-token": memberToken } });
    expect(ok.body).toEqual({ id: memberId, ...upd, userId: null, source: "guest" });
    // a guest token can't touch owner-added members
    const ownerMember = { ...code, memberId: g.members[0].id };
    expect((await api(guest, "PUT", "/x", env, { params: ownerMember, body: upd, headers: { "x-member-token": memberToken } })).res.status).toBe(404);

    expect((await api(guest, "DELETE", "/x", env, { params: target, headers: { "x-member-token": memberToken } })).body).toEqual({ ok: true });
    expect((await api(join, "GET", "/x", env, { params: code })).body.members).toHaveLength(2);
  });

  it("only a joined guest gets the whole group, with places and kinds", async () => {
    const { code } = await setup();
    const joined = (await api(join, "POST", "/x", env, { params: code, body: { name: "Gus", label: "Bedok", lat: 1.324, lon: 103.93 } })).body;
    const target = { ...code, memberId: joined.memberId };
    // no token, a wrong token, or another code's member: 404, nothing leaks
    expect((await api(guest, "GET", "/x", env, { params: target })).res.status).toBe(404);
    const wrong = await api(guest, "GET", "/x", env, { params: target, headers: { "x-member-token": "A".repeat(43) } });
    expect(wrong.res.status).toBe(404);
    expect(wrong.text).not.toMatch(/lat|Bedok/);
    const r = await api(guest, "GET", "/x", env, { params: target, headers: { "x-member-token": joined.memberToken } });
    expect(r.res.status).toBe(200);
    expect(r.body.groupName).toBe("Lunch");
    expect(r.body.ownerName).toBe("Ann");
    expect(Array.isArray(r.body.kinds)).toBe(true);
    expect(r.body.members).toHaveLength(3);
    expect(r.body.members[2]).toEqual({ id: joined.memberId, name: "Gus", label: "Bedok", lat: 1.324, lon: 103.93, you: true });
    expect(r.body.members.filter((m: { you: boolean }) => m.you)).toHaveLength(1);
    expect(typeof r.body.members[0].lat).toBe("number");
    // after leaving, the token no longer opens the group
    await api(guest, "DELETE", "/x", env, { params: target, headers: { "x-member-token": joined.memberToken } });
    expect((await api(guest, "GET", "/x", env, { params: target, headers: { "x-member-token": joined.memberToken } })).res.status).toBe(404);
  });

  it("a signed-in guest is linked to their account and becomes the owner's friend", async () => {
    const { a, g, code } = await setup();
    const b = await login(env, key, "s2", "Ben");
    const joined = await api(join, "POST", "/x", env, { cookie: b.cookie, params: code, body: { name: "Ben", label: "Bedok", lat: 1.324, lon: 103.93 } });
    expect(joined.res.status).toBe(201);
    const owner = await api(group, "GET", "/x", env, { cookie: a.cookie, params: { id: g.id } });
    expect(owner.body.members[2].userId).toBe(b.id);
    expect((await api(friends, "GET", "/x", env, { cookie: a.cookie })).body.map((f: { name: string }) => f.name)).toEqual(["Ben"]);
    expect((await api(friends, "GET", "/x", env, { cookie: b.cookie })).body.map((f: { name: string }) => f.name)).toEqual(["Ann"]);
    // the owner joining their own link doesn't befriend themself
    await api(join, "POST", "/x", env, { cookie: a.cookie, params: code, body: { name: "Ann", label: "Bishan", lat: 1.35, lon: 103.85 } });
    expect((await api(friends, "GET", "/x", env, { cookie: a.cookie })).body).toHaveLength(1);
  });

  it("404 for unknown codes, CSRF guard applies to guests too", async () => {
    const { code } = await setup();
    expect((await api(join, "GET", "/x", env, { params: { code: "AAAAAAAAAAAA" } })).res.status).toBe(404);
    expect((await api(join, "GET", "/x", env, { params: { code: "../etc" } })).res.status).toBe(404);
    const body = { name: "Gus", ...P() };
    expect((await api(join, "POST", "/x", env, { params: code, body, origin: "https://evil.example" })).res.status).toBe(403);
  });

  it("enforces the 6-member cap on join", async () => {
    const { code } = await setup(5);
    expect((await api(join, "POST", "/x", env, { params: code, body: { name: "Six", ...P() } })).res.status).toBe(201);
    const r = await api(join, "POST", "/x", env, { params: code, body: { name: "Seven", ...P() } });
    expect(r.res.status).toBe(409);
    expect(r.body.error.code).toBe("group_full");
    expect((await api(join, "GET", "/x", env, { params: code })).body.full).toBe(true);
  });

  it("owner PATCH keeps a listed guest unchanged and drops unlisted guests", async () => {
    const { a, g, code } = await setup(1);
    const g1 = (await api(join, "POST", "/x", env, { params: code, body: { name: "G1", label: "Yishun", lat: 1.429, lon: 103.835 } })).body;
    await api(join, "POST", "/x", env, { params: code, body: { name: "G2", ...P() } });
    const r = await api(group, "PATCH", "/x", env, {
      cookie: a.cookie,
      params: { id: g.id },
      body: { members: [{ id: g1.memberId, name: "Hacked", lat: 1.2, lon: 103.7, label: "x" }, member("New")] },
    });
    expect(r.body.members.map((m: { name: string; label: string; source: string }) => [m.name, m.label, m.source])).toEqual([
      ["G1", "Yishun", "guest"],
      ["New", "Bishan MRT", "owner"],
    ]);
    expect(r.body.members[0].id).toBe(g1.memberId);
    // the kept guest can still edit with their token
    const put = await api(guest, "PUT", "/x", env, { params: { ...code, memberId: g1.memberId }, body: { name: "G1b", ...P() }, headers: { "x-member-token": g1.memberToken } });
    expect(put.res.status).toBe(200);
  });
});

describe("friends", () => {
  it("accepts a code both ways, lists friends with homes, keeps homes private from others", async () => {
    const a = await login(env, key, "s1", "Ann");
    const b = await login(env, key, "s2", "Ben");
    const c = await login(env, key, "s3", "Cat");
    await api(home, "PUT", "/api/me/home", env, { cookie: a.cookie, body: P() });

    const code1 = (await api(friendCode, "GET", "/x", env, { cookie: a.cookie })).body.code;
    expect(code1).toMatch(/^[0-9A-Za-z]{12}$/);
    expect((await api(friendCode, "GET", "/x", env, { cookie: a.cookie })).body.code).toBe(code1); // stable

    const acc = await api(accept, "POST", "/x", env, { cookie: b.cookie, body: { code: code1 } });
    expect(acc.body).toEqual({ friend: { id: a.id, name: "Ann", picture: expect.any(String), home: P() } });
    await api(accept, "POST", "/x", env, { cookie: b.cookie, body: { code: code1 } }); // duplicate: ignored
    expect((await api(accept, "POST", "/x", env, { cookie: a.cookie, body: { code: code1 } })).body).toEqual({ friend: null }); // self
    expect((await api(accept, "POST", "/x", env, { cookie: a.cookie, body: { code: "AAAAAAAAAAAA" } })).res.status).toBe(404);

    const bList = await api(friends, "GET", "/x", env, { cookie: b.cookie });
    expect(bList.body).toEqual([{ id: a.id, name: "Ann", picture: expect.any(String), home: P() }]);
    expect(bList.text).not.toContain("example.invalid");
    const aList = await api(friends, "GET", "/x", env, { cookie: a.cookie });
    expect(aList.body.map((f: { id: string }) => f.id)).toEqual([b.id]);
    expect((await api(friends, "GET", "/x", env, { cookie: c.cookie })).body).toEqual([]);

    // a friend can be added to a group by userId; a stranger can't
    const mk = (cookie: string, userId: string) =>
      api(groups, "POST", "/api/groups", env, { cookie, body: { kinds: ["cafe"], members: [member("Ann", { userId })] } });
    const g = await mk(b.cookie, a.id);
    expect(g.res.status).toBe(201);
    expect(g.body.members[0]).toMatchObject({ userId: a.id, source: "friend" });
    expect((await mk(c.cookie, a.id)).res.status).toBe(400);

    // unfriend removes both directions
    expect((await api(friendDelete, "DELETE", "/x", env, { cookie: a.cookie, params: { id: b.id } })).body).toEqual({ ok: true });
    expect((await api(friends, "GET", "/x", env, { cookie: a.cookie })).body).toEqual([]);
    expect((await api(friends, "GET", "/x", env, { cookie: b.cookie })).body).toEqual([]);
  });

  it("requires sign-in", async () => {
    expect((await api(friends, "GET", "/x", env)).res.status).toBe(401);
    expect((await api(accept, "POST", "/x", env, { body: { code: "AAAAAAAAAAAA" } })).res.status).toBe(401);
  });
});


describe("names can't be invisible or flipped", () => {
  it("strips direction overrides and zero-width characters", () => {
    expect(text("\u202eevil", "name", 14)).toBe("evil");
    expect(text("A\u200bnn\ufeff", "name", 14)).toBe("Ann");
    expect(() => text("\u200b\u200b", "name", 14)).toThrow();
    expect(text("👨‍👩‍👧 fam", "name", 14)).toBe("👨‍👩‍👧 fam"); // emoji joiners stay
  });
});
