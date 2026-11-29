import type { Group, GroupMember, GroupSummary, MemberSource } from "../../../shared/api.ts";
import type { VenueCategory } from "../../../shared/data-files.ts";
import { badRequest, HttpError } from "./http.ts";
import { randomBase62 } from "./ids.ts";
import type { AuthEnv } from "./types.ts";
import { coords, isObject, text } from "./validate.ts";

export const MAX_MEMBERS = 6;
export const MAX_GROUPS = 50;
export const MEMBER_NAME_MAX = 14;
export const GROUP_NAME_MAX = 40;
export const DEFAULT_GROUP_NAME = "Lepak group";

interface GroupRow {
  id: string;
  name: string;
  kinds: string;
  guest_code: string;
  created_at: number;
  updated_at: number;
}

export interface MemberRow {
  id: string;
  name: string;
  label: string;
  lat: number;
  lon: number;
  user_id: string | null;
  source: MemberSource;
}

function parseKinds(s: string): VenueCategory[] {
  try {
    return JSON.parse(s) as VenueCategory[];
  } catch {
    return [];
  }
}

const toMember = (m: MemberRow): GroupMember => ({
  id: m.id,
  name: m.name,
  label: m.label,
  lat: m.lat,
  lon: m.lon,
  userId: m.user_id,
  source: m.source,
});

export async function memberRows(env: AuthEnv, groupId: string): Promise<MemberRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT id, name, label, lat, lon, user_id, source FROM members WHERE group_id = ? ORDER BY position, created_at",
  )
    .bind(groupId)
    .all<MemberRow>();
  return results;
}

/** The full group, or null when it doesn't exist or isn't owned by `ownerId`. */
export async function loadGroup(env: AuthEnv, id: string, ownerId: string): Promise<Group | null> {
  const g = await env.DB.prepare("SELECT id, name, kinds, guest_code, created_at, updated_at FROM groups WHERE id = ? AND owner_id = ?")
    .bind(id, ownerId)
    .first<GroupRow>();
  if (!g) return null;
  return {
    id: g.id,
    name: g.name,
    kinds: parseKinds(g.kinds),
    guestCode: g.guest_code,
    members: (await memberRows(env, g.id)).map(toMember),
    createdAt: g.created_at,
    updatedAt: g.updated_at,
  };
}

export async function requireGroup(env: AuthEnv, id: string, ownerId: string): Promise<Group> {
  const g = /^[0-9A-Za-z]{10}$/.test(id) ? await loadGroup(env, id, ownerId) : null;
  if (!g) throw new HttpError(404, "not_found", "Group not found");
  return g;
}

export async function listGroups(env: AuthEnv, ownerId: string): Promise<GroupSummary[]> {
  const { results } = await env.DB.prepare(
    `SELECT g.id, g.name, g.kinds, g.updated_at, (SELECT COUNT(*) FROM members m WHERE m.group_id = g.id) AS member_count
     FROM groups g WHERE g.owner_id = ? ORDER BY g.updated_at DESC`,
  )
    .bind(ownerId)
    .all<{ id: string; name: string; kinds: string; updated_at: number; member_count: number }>();
  return results.map((r) => ({ id: r.id, name: r.name, kinds: parseKinds(r.kinds), memberCount: r.member_count, updatedAt: r.updated_at }));
}

export function groupName(v: unknown): string {
  return text(v, "name", GROUP_NAME_MAX, true) || DEFAULT_GROUP_NAME;
}

/** One planned member: kept guest (position only), updated existing member, or new member. */
type Plan =
  | { kind: "keepGuest"; id: string }
  | { kind: "upsert"; id: string; isNew: boolean; name: string; label: string; lat: number; lon: number; userId: string | null; source: MemberSource };

/** Validates a members list against the owner's existing members and friendships. */
export async function planMembers(env: AuthEnv, ownerId: string, input: unknown, existing: MemberRow[]): Promise<Plan[]> {
  if (!Array.isArray(input)) throw badRequest("members must be an array");
  if (input.length > MAX_MEMBERS) throw new HttpError(409, "group_full", `At most ${MAX_MEMBERS} members`);
  const byId = new Map(existing.map((m) => [m.id, m]));
  const seen = new Set<string>();
  const plans: Plan[] = [];
  for (const raw of input) {
    if (!isObject(raw)) throw badRequest("Each member must be an object");
    let id: string;
    let isNew = true;
    if (raw.id !== undefined && raw.id !== null) {
      const old = typeof raw.id === "string" ? byId.get(raw.id) : undefined;
      if (!old || seen.has(old.id)) throw badRequest("members: unknown or repeated id");
      seen.add(old.id);
      if (old.source === "guest") {
        plans.push({ kind: "keepGuest", id: old.id });
        continue;
      }
      id = old.id;
      isNew = false;
    } else {
      id = randomBase62(10);
    }
    const name = text(raw.name, "member name", MEMBER_NAME_MAX);
    const label = text(raw.label, "member label", 80);
    const { lat, lon } = coords(raw.lat, raw.lon);
    let userId: string | null = null;
    let source: MemberSource = "owner";
    if (raw.userId !== undefined && raw.userId !== null) {
      if (typeof raw.userId !== "string") throw badRequest("userId must be a string");
      if (raw.userId === ownerId) userId = ownerId;
      else {
        const f = await env.DB.prepare("SELECT 1 AS ok FROM friendships WHERE user_id = ? AND friend_id = ?").bind(ownerId, raw.userId).first();
        if (!f) throw badRequest("userId is not one of your friends");
        userId = raw.userId;
        source = "friend";
      }
    }
    plans.push({ kind: "upsert", id, isNew, name, label, lat, lon, userId, source });
  }
  return plans;
}

/** Statements that make the group's member list exactly `plans`, in order. Anything not listed is deleted. */
export function memberStatements(env: AuthEnv, groupId: string, plans: Plan[], now: number): D1PreparedStatement[] {
  const db = env.DB;
  const keep = JSON.stringify(plans.map((p) => p.id));
  const out = [db.prepare("DELETE FROM members WHERE group_id = ? AND id NOT IN (SELECT value FROM json_each(?))").bind(groupId, keep)];
  plans.forEach((p, position) => {
    if (p.kind === "keepGuest") {
      out.push(db.prepare("UPDATE members SET position = ? WHERE id = ? AND group_id = ?").bind(position, p.id, groupId));
    } else if (p.isNew) {
      out.push(
        db
          .prepare(
            `INSERT INTO members (id, group_id, position, name, label, lat, lon, user_id, source, guest_token_hash, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
          )
          .bind(p.id, groupId, position, p.name, p.label, p.lat, p.lon, p.userId, p.source, now, now),
      );
    } else {
      out.push(
        db
          .prepare(
            "UPDATE members SET position = ?, name = ?, label = ?, lat = ?, lon = ?, user_id = ?, source = ?, updated_at = ? WHERE id = ? AND group_id = ?",
          )
          .bind(position, p.name, p.label, p.lat, p.lon, p.userId, p.source, now, p.id, groupId),
      );
    }
  });
  return out;
}

/** Guest link lookup. Codes are 12-char base62; anything else is a plain 404. */
export async function groupByCode(env: AuthEnv, code: string): Promise<{ id: string; name: string; owner_id: string; owner_name: string }> {
  const g = /^[0-9A-Za-z]{12}$/.test(code)
    ? await env.DB.prepare("SELECT g.id, g.name, g.owner_id, u.name AS owner_name FROM groups g JOIN users u ON u.id = g.owner_id WHERE g.guest_code = ?")
        .bind(code)
        .first<{ id: string; name: string; owner_id: string; owner_name: string }>()
    : null;
  if (!g) throw new HttpError(404, "not_found", "This link doesn't work any more");
  return g;
}
