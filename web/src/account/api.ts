import type {
  AcceptFriendResponse, ApiError, CreateGroupRequest, Friend, FriendCodeResponse, Group, GroupSummary,
  JoinInfo, JoinRequest, JoinResponse, MeResponse, OkResponse, Place, UpdateGroupRequest,
  GuestGroup,
} from "@shared/api.ts";
import { ApiFailure } from "../lib/api.ts";

const BASE = (import.meta.env.VITE_API_BASE ?? "").replace(/\/$/, "");

/** JSON call with the session cookie. Writes always send Content-Type: application/json (the server's CSRF rule). */
async function call<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const write = method !== "GET";
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      credentials: BASE ? "include" : "same-origin",
      headers: { Accept: "application/json", ...(write ? { "Content-Type": "application/json" } : {}), ...headers },
      body: write ? JSON.stringify(body ?? {}) : undefined,
    });
  } catch {
    throw new ApiFailure("network", 0, "Can't reach lepak right now");
  }
  const type = res.headers.get("content-type") ?? "";
  const data = type.includes("json") ? ((await res.json()) as T | ApiError) : null;
  if (!res.ok || !data) {
    const err = (data as ApiError | null)?.error;
    throw new ApiFailure(err?.code ?? "internal", res.status, err?.message ?? "Something went wrong");
  }
  return data as T;
}

export const getMe = () => call<MeResponse>("GET", "/api/me");
export const signInGoogle = (credential: string) => call<MeResponse>("POST", "/api/auth/google", { credential });
export const signOut = () => call<OkResponse>("POST", "/api/auth/logout");
export const deleteAccount = () => call<OkResponse>("DELETE", "/api/me");
export const putHome = (home: Place | null) => call<MeResponse>("PUT", "/api/me/home", home);

export const listGroups = () => call<GroupSummary[]>("GET", "/api/groups");
export const createGroup = (g: CreateGroupRequest) => call<Group>("POST", "/api/groups", g);
export const getGroup = (id: string) => call<Group>("GET", `/api/groups/${encodeURIComponent(id)}`);
export const patchGroup = (id: string, g: UpdateGroupRequest) => call<Group>("PATCH", `/api/groups/${encodeURIComponent(id)}`, g);
export const deleteGroup = (id: string) => call<OkResponse>("DELETE", `/api/groups/${encodeURIComponent(id)}`);

const join = (code: string) => `/api/join/${encodeURIComponent(code)}`;
export const getJoin = (code: string) => call<JoinInfo>("GET", join(code));
export const postJoin = (code: string, body: JoinRequest) => call<JoinResponse>("POST", join(code), body);
export const putJoin = (code: string, memberId: string, token: string, body: JoinRequest) =>
  call<OkResponse>("PUT", `${join(code)}/${encodeURIComponent(memberId)}`, body, { "X-Member-Token": token });
export const getGuestGroup = (code: string, memberId: string, token: string) =>
  call<GuestGroup>("GET", `${join(code)}/${encodeURIComponent(memberId)}`, undefined, { "X-Member-Token": token });
export const deleteJoin = (code: string, memberId: string, token: string) =>
  call<OkResponse>("DELETE", `${join(code)}/${encodeURIComponent(memberId)}`, undefined, { "X-Member-Token": token });

export const listFriends = () => call<Friend[]>("GET", "/api/friends");
export const friendCode = () => call<FriendCodeResponse>("GET", "/api/friends/code");
export const acceptFriend = (code: string) => call<AcceptFriendResponse>("POST", "/api/friends/accept", { code });
