import type { ApiError } from "../../../shared/api.ts";

export type ErrorCode = ApiError["error"]["code"];

/** JSON error in the ApiError shape. Errors are never cached. */
export function errorResponse(status: number, code: ErrorCode, message: string, extra: Record<string, string> = {}): Response {
  const body: ApiError = { error: { code, message } };
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra },
  });
}
