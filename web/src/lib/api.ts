import type { ApiError, HealthResponse, SearchResponse } from "@shared/api.ts";

const BASE = (import.meta.env.VITE_API_BASE ?? "").replace(/\/$/, "");

export class ApiFailure extends Error {
  code: ApiError["error"]["code"] | "network";
  status: number;
  retryAfter: number | null;
  constructor(code: ApiFailure["code"], status: number, message: string, retryAfter: number | null = null) {
    super(message);
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

/** Dev only: when the backend isn't running (brief D not started), answer from a small canned list instead. */
let useMock = false;
const mock = async () => (await import("./apiMock")).mockApi;

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, { signal, headers: { Accept: "application/json" } });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiFailure("network", 0, "Can't reach the address service");
  }
  const type = res.headers.get("content-type") ?? "";
  if (!type.includes("json")) throw new ApiFailure("network", res.status, "The address service isn't available");
  const body = (await res.json()) as T | ApiError;
  if (!res.ok) {
    const err = (body as ApiError).error;
    const ra = Number(res.headers.get("retry-after"));
    throw new ApiFailure(err?.code ?? "internal", res.status, err?.message ?? "Address search failed", Number.isFinite(ra) && ra > 0 ? ra : null);
  }
  return body as T;
}

export type AddressService = "unknown" | "ok" | "off";

/** Ping /api/health once on load: tells the UI whether address search can work. */
export async function checkHealth(): Promise<AddressService> {
  try {
    const h = await getJson<HealthResponse>("/api/health");
    return h.onemap === "ok" ? "ok" : "off";
  } catch {
    if (import.meta.env.DEV) {
      useMock = true;
      return "ok";
    }
    return "off";
  }
}

export async function searchAddress(q: string, page = 1, signal?: AbortSignal): Promise<SearchResponse> {
  if (import.meta.env.DEV && useMock) return (await mock()).search(q, page, signal);
  return getJson<SearchResponse>(`/api/search?q=${encodeURIComponent(q)}&page=${page}`, signal);
}
