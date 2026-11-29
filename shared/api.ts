/**
 * Backend HTTP contract (Cloudflare Pages Functions in web/functions/; see ARCHITECTURE "User decisions"). Lead-owned. Version 1.
 * Base URL: VITE_API_BASE (empty = same origin; Vite dev server proxies /api to wrangler pages dev on localhost:8788).
 * All responses are JSON. Errors use ApiError with a matching HTTP status.
 */

/** GET /api/health -> 200 */
export interface HealthResponse {
  ok: true;
  version: string; // backend package version
  onemap: "ok" | "no_credentials" | "token_error"; // state of the OneMap token, without calling OneMap
}

/**
 * GET /api/search?q=<text>&page=<1..>
 *   q: 2..80 chars after trimming (postal code, block + street, building, MRT station...)
 *   page: optional, default 1
 * -> 200 SearchResponse (results may be empty)
 * -> 400 ApiError {code:"bad_query"}, 429 {code:"rate_limited"} (+ Retry-After header),
 *    502 {code:"upstream"} when OneMap fails, 503 {code:"no_credentials"}
 * Responses are cached server-side (normalised q + page) and carry Cache-Control: public, max-age=86400.
 */
export interface SearchResponse {
  query: string; // normalised query echoed back
  page: number;
  totalPages: number;
  results: AddressHit[]; // at most 10, OneMap order
}

export interface AddressHit {
  label: string; // short, title-cased: building name if any, else "Blk 123 Bishan St 12"
  sub: string; // rest of the address, e.g. "123 Bishan Street 12, Singapore 570123"
  postal: string | null; // 6 digits or null
  lat: number;
  lon: number;
}

export type ApiErrorCode =
  | "bad_query" | "rate_limited" | "upstream" | "no_credentials" | "internal"
  // accounts, groups, guests, friends
  | "bad_request" // invalid JSON or field (message says which)
  | "unauthorized" // no or expired session (or a bad Google credential on /api/auth/google)
  | "not_found" // unknown id/code, or not yours (ownership failures are 404, never 403)
  | "bad_origin" // CSRF guard: Origin missing or not this site
  | "unsupported_media_type" // mutating request without Content-Type: application/json
  | "method_not_allowed"
  | "group_full" // 6 members already
  | "too_many_groups" // 50 groups per user
  | "not_configured"; // GOOGLE_CLIENT_ID not set on the server

export interface ApiError {
  error: { code: ApiErrorCode; message: string };
}

/* ------------------------------------------------------------------------------------------------
 * Accounts, groups (rooms), guest links and friends. Backed by D1. Version 1.
 * Session: HttpOnly cookie `lepak_session` (SameSite=Lax, Path=/), set by POST /api/auth/google.
 * Send requests with `credentials: "include"` (same origin works with the default "same-origin").
 * Every POST/PUT/PATCH/DELETE must send `Content-Type: application/json` (even with no body) and
 * come from this site (Origin check), else 415 unsupported_media_type / 403 bad_origin.
 * Writes are rate-limited per client (429 rate_limited + Retry-After).
 * Coordinates are validated to lat 1.15..1.48, lon 103.6..104.1.
 * ---------------------------------------------------------------------------------------------- */

import type { VenueCategory } from "./data-files.ts";

export interface Place {
  label: string; // 1..80 chars
  lat: number;
  lon: number;
}

export interface PublicUser {
  id: string;
  name: string;
  picture: string | null; // https URL from Google or null
}

/** POST /api/auth/google {credential} -> 200 MeResponse + Set-Cookie. 401 unauthorized if the ID token is invalid. */
export interface GoogleAuthRequest {
  credential: string; // GIS ID token (JWT)
}

/** GET /api/me -> 200 MeResponse | 401. POST /api/auth/google also returns this. */
export interface MeResponse {
  user: PublicUser;
  home: Place | null;
}

/** PUT /api/me/home body: a Place, or null to clear. -> 200 MeResponse. */
export type PutHomeRequest = Place | null;

/** POST /api/auth/logout -> 200 OkResponse (cookie cleared). Also returned by deletes. */
export interface OkResponse {
  ok: true;
}

export type MemberSource = "owner" | "friend" | "guest";

export interface GroupMember {
  id: string;
  name: string; // 1..14 chars
  label: string; // 1..80 chars
  lat: number;
  lon: number;
  userId: string | null; // linked account (the owner themself or a friend), null otherwise
  source: MemberSource; // owner = typed by the owner, friend = a friend's account, guest = joined via the guest link
}

/**
 * One entry of a members list (create/update). Send `id` to keep an existing member's id:
 * a guest member is then kept unchanged (other fields ignored), any other member is updated.
 * Guest members left out of a PATCH list are removed. `userId` must be yourself or a friend.
 */
export interface MemberInput {
  id?: string;
  name?: string;
  label?: string;
  lat?: number;
  lon?: number;
  userId?: string | null;
}

/** POST /api/groups -> 201 Group. 409 too_many_groups at 50. */
export interface CreateGroupRequest {
  name?: string; // 0..40 chars, default "Lepak group"
  kinds: VenueCategory[]; // non-empty subset of VENUE_CATEGORIES
  members: MemberInput[]; // 0..6
}

/** PATCH /api/groups/:id -> 200 Group. Every field optional; `members` replaces the list. */
export interface UpdateGroupRequest {
  name?: string;
  kinds?: VenueCategory[];
  members?: MemberInput[];
}

/** GET /api/groups/:id, POST/PATCH responses, POST /api/groups/:id/rotate-code. Owner only (others get 404). */
export interface Group {
  id: string;
  name: string;
  kinds: VenueCategory[];
  guestCode: string; // share as /join/<guestCode>; rotating it kills the old link and guests' edit rights
  members: GroupMember[];
  createdAt: number; // epoch ms
  updatedAt: number;
}

/** GET /api/groups -> 200 GroupSummary[] (newest first). DELETE /api/groups/:id -> 200 OkResponse. */
export interface GroupSummary {
  id: string;
  name: string;
  kinds: VenueCategory[];
  memberCount: number;
  updatedAt: number;
}

/** GET /api/join/:code (no login) -> 200 JoinInfo | 404. Names only: places are shown only to members who joined (GuestGroup). */
export interface JoinInfo {
  groupName: string;
  ownerName: string;
  members: { name: string }[];
  full: boolean;
}

/** POST /api/join/:code (no login) -> 201 JoinResponse | 409 group_full. PUT /api/join/:code/:memberId uses the same body. */
export interface JoinRequest {
  name: string;
  label: string;
  lat: number;
  lon: number;
}

/**
 * GET /api/join/:code/:memberId (header X-Member-Token) -> 200 GuestGroup | 404.
 * Only someone who has joined gets everyone's places, so they can see the same spot as the owner.
 */
export interface GuestGroup {
  groupName: string;
  ownerName: string;
  kinds: VenueCategory[];
  members: { id: string; name: string; label: string; lat: number; lon: number; you: boolean }[];
}

/** Keep memberToken (e.g. localStorage); send it as header X-Member-Token to PUT/DELETE /api/join/:code/:memberId. */
export interface JoinResponse {
  memberId: string;
  memberToken: string;
}

/** GET /api/friends/code -> 200 FriendCodeResponse (created on first call). */
export interface FriendCodeResponse {
  code: string;
}

/** POST /api/friends/accept {code} -> 200 AcceptFriendResponse (friend null for your own code) | 404 unknown code. */
export interface AcceptFriendRequest {
  code: string;
}

export interface AcceptFriendResponse {
  friend: Friend | null;
}

/** GET /api/friends -> 200 Friend[]. DELETE /api/friends/:id -> 200 OkResponse (both directions removed). */
export interface Friend {
  id: string;
  name: string;
  picture: string | null;
  home: Place | null; // visible to friends only
}
