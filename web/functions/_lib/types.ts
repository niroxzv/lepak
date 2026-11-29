/** Environment bindings. Secrets: ONEMAP_EMAIL, ONEMAP_PASSWORD. Everything else is optional. */
export interface Env {
  ONEMAP_EMAIL?: string;
  ONEMAP_PASSWORD?: string;
  /** Comma-separated origins allowed for CORS (local dev only; production is same origin). */
  ALLOWED_ORIGINS?: string;
  RATE_PER_MIN?: string;
  GLOBAL_PER_MIN?: string;
  CACHE_TTL_S?: string;
}

/** Bindings for the account/group/friend routes (D1 binding DB, see wrangler.toml). */
export interface AuthEnv extends Env {
  DB: D1Database;
  /** Google OAuth web client id (plain var, not a secret). Without it /api/auth/google answers 503 not_configured. */
  GOOGLE_CLIENT_ID?: string;
  /** Session lifetime in days, default 30. */
  SESSION_DAYS?: string;
  /** Writes (POST/PUT/PATCH/DELETE) per client per minute, default 30. */
  WRITE_PER_MIN?: string;
}

export const VERSION = "0.1.0";

export function intEnv(v: string | undefined, dflt: number): number {
  const n = v === undefined ? NaN : Number.parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : dflt;
}
