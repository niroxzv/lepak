import type { MeResponse } from "../../../shared/api.ts";
import { HttpError } from "./http.ts";
import { randomToken, sha256Hex } from "./ids.ts";
import { intEnv, type AuthEnv } from "./types.ts";
import { placeFromRow } from "./validate.ts";

export const SESSION_COOKIE = "lepak_session";

export interface UserRow {
  id: string;
  name: string;
  picture: string | null;
  home_label: string | null;
  home_lat: number | null;
  home_lon: number | null;
}

export const USER_COLS = "u.id, u.name, u.picture, u.home_label, u.home_lat, u.home_lon";

export function meBody(u: UserRow): MeResponse {
  return { user: { id: u.id, name: u.name, picture: u.picture }, home: placeFromRow(u.home_label, u.home_lat, u.home_lon) };
}

export function readCookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/** `Secure` is dropped only for plain-http localhost dev servers. */
function cookieAttrs(req: Request, maxAgeS: number): string {
  const u = new URL(req.url);
  const dev = u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
  return `HttpOnly;${dev ? "" : " Secure;"} SameSite=Lax; Path=/; Max-Age=${maxAgeS}`;
}

/** Creates a session row and returns the Set-Cookie value. Expired sessions are swept on the way. */
export async function createSession(req: Request, env: AuthEnv, userId: string): Promise<string> {
  const days = intEnv(env.SESSION_DAYS, 30);
  const now = Date.now();
  const token = randomToken();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
    env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)").bind(
      await sha256Hex(token),
      userId,
      now + days * 86_400_000,
      now,
    ),
  ]);
  return `${SESSION_COOKIE}=${token}; ${cookieAttrs(req, days * 86400)}`;
}

export function clearCookie(req: Request): string {
  return `${SESSION_COOKIE}=; ${cookieAttrs(req, 0)}`;
}

function sessionToken(req: Request): string | null {
  const t = readCookie(req, SESSION_COOKIE);
  return t && /^[A-Za-z0-9_-]{43}$/.test(t) ? t : null;
}

export async function currentUser(req: Request, env: AuthEnv): Promise<UserRow | null> {
  const token = sessionToken(req);
  if (!token) return null;
  return env.DB.prepare(
    `SELECT ${USER_COLS} FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?`,
  )
    .bind(await sha256Hex(token), Date.now())
    .first<UserRow>();
}

export async function requireUser(req: Request, env: AuthEnv): Promise<UserRow> {
  const u = await currentUser(req, env);
  if (!u) throw new HttpError(401, "unauthorized", "Sign in first");
  return u;
}

export async function destroySession(req: Request, env: AuthEnv): Promise<void> {
  const token = sessionToken(req);
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256Hex(token)).run();
}
