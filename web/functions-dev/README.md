# Lepak OneMap proxy (Cloudflare Pages Functions)

## Verified Cloudflare facts (checked 2026-11-28)

- Pages Functions bindings: only a subset is supported (KV, Durable Objects, R2, D1, Vectorize, Workers AI, service bindings, queue producers, Hyperdrive, Analytics Engine, env vars, secrets). **The Rate Limiting binding is not listed**, so `_lib/ratelimit.ts` is a best-effort per-isolate fixed-window limiter. Limits are approximate. https://developers.cloudflare.com/pages/functions/bindings/
- Free plan limits: 100,000 requests/day (reset 00:00 UTC), 10 ms CPU per request, 50 subrequests per invocation, Cache API calls (put/match/delete) share that 50 quota. https://developers.cloudflare.com/workers/platform/limits/
- Cache API (`caches.default`): works in Pages Functions on `*.pages.dev` and custom domains; per-data-centre only (no replication, delete is local too); `put()` honours `Cache-Control`, so responses need a `max-age`; `match()` never hits origin. https://developers.cloudflare.com/workers/runtime-apis/cache/
- Local run: `npx wrangler pages dev` serves assets plus Functions on http://localhost:8788. https://developers.cloudflare.com/pages/functions/local-development/
- Not verified from the docs page fetched: `.dev.vars` handling (standard Wrangler behaviour; test it on first local run).

## Run locally

```sh
cd web/functions-dev && npm install  # dev deps live here, not in web/package.json
npm test                             # vitest, OneMap mocked
npm run typecheck                    # tsc --noEmit
cd .. && cp .dev.vars.example .dev.vars   # fill ONEMAP_EMAIL / ONEMAP_PASSWORD, git-ignore it
npm run build && npx wrangler pages dev   # after the frontend builds to dist/
```

Live smoke test (`test/live-smoke.test.ts`) is skipped unless `ONEMAP_EMAIL` (and password) are set.

## Env vars in Cloudflare (Settings > Variables and Secrets)

| Name | Type | Notes |
|---|---|---|
| `ONEMAP_EMAIL` | Secret | OneMap account |
| `ONEMAP_PASSWORD` | Secret | OneMap account |
| `CACHE_TTL_S` | Plaintext | default 86400 |
| `RATE_PER_MIN` | Plaintext | per client, default 30 |
| `GLOBAL_PER_MIN` | Plaintext | per isolate, default 200 |
| `ALLOWED_ORIGINS` | Plaintext | local dev only; leave unset in production |

Without credentials `/api/health` reports `no_credentials`. No credentials, tokens or query text are logged.

## Accounts, groups, guest links, friends (D1)

Types for every request/response are in `shared/api.ts`. Errors use the same `ApiError` shape.

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/api/auth/google` | none | `{credential}` (GIS ID token) -> `MeResponse` + `Set-Cookie: lepak_session` |
| POST | `/api/auth/logout` | cookie (optional) | deletes the session, clears the cookie |
| GET | `/api/me` | cookie | `{user:{id,name,picture}, home}` or 401 |
| PUT | `/api/me/home` | cookie | `{label,lat,lon}` or `null` |
| GET / POST | `/api/groups` | cookie | list (summaries, newest first) / create (max 50 per user) |
| GET / PATCH / DELETE | `/api/groups/:id` | cookie, owner | others get 404; PATCH `members` replaces the list |
| POST | `/api/groups/:id/rotate-code` | cookie, owner | new guest code; old link 404s |
| GET / POST | `/api/join/:code` | none | names only / join as guest -> `{memberId, memberToken}` |
| PUT / DELETE | `/api/join/:code/:memberId` | `X-Member-Token` | guest edits or removes their own entry |
| GET | `/api/friends` | cookie | friends with their homes |
| GET | `/api/friends/code` | cookie | your friend code (created on first call) |
| POST | `/api/friends/accept` | cookie | `{code}` -> mutual friendship |
| DELETE | `/api/friends/:id` | cookie | unfriend (both ways) |

- **Sign-in**: Google ID tokens are checked with WebCrypto (RS256 against `https://www.googleapis.com/oauth2/v3/certs`, keys cached per `Cache-Control` in memory and `caches.default`), `iss`, `aud === GOOGLE_CLIENT_ID`, `exp`/`iat` with 60 s skew, `email_verified`. No client secret.
- **Sessions**: 32 random bytes in an `HttpOnly; Secure; SameSite=Lax; Path=/` cookie (no `Secure` on `http://localhost`/`127.0.0.1`), only the SHA-256 hash is stored, `SESSION_DAYS` (default 30). Expired rows are swept on each sign-in.
- **CSRF**: every POST/PUT/PATCH/DELETE needs `Content-Type: application/json` (415 otherwise) and an `Origin` equal to the site's own origin or listed in `ALLOWED_ORIGINS` (403 `bad_origin`). Writes are rate-limited per client (`WRITE_PER_MIN`, default 30, per isolate).
- **Privacy**: emails are stored but never returned; guests see member names only; a user's home is shown only to friends. Nothing is logged.
- Limits: 6 members per group, member name 14 chars, label 80, group name 40, lat 1.15-1.48, lon 103.6-104.1.

### Database

Schema lives in `web/migrations/` (`0001_init.sql`). From `web/`:

```sh
functions-dev/node_modules/.bin/wrangler d1 migrations apply lepak-db --local    # local dev (.wrangler/state, git-ignored)
functions-dev/node_modules/.bin/wrangler d1 migrations apply lepak-db --remote   # live DB: run this yourself before deploying
```

Tests use `test/d1-shim.ts`, a small D1 stand-in on Node's built-in `node:sqlite` (in memory, migrations applied, foreign keys on), so no extra dependencies. Google's JWKS is stubbed with a test RSA key generated by WebCrypto.

| Name | Type | Notes |
|---|---|---|
| `GOOGLE_CLIENT_ID` | Plaintext | set in `wrangler.toml` `[vars]` |
| `SESSION_DAYS` | Plaintext | default 30 |
| `WRITE_PER_MIN` | Plaintext | default 30 |
