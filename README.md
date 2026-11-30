# lepak

**Find a fair place to meet your friends in Singapore.**

Add where everyone lives, pick the kind of place you want (mall, hawker centre, food court, café), and lepak searches Singapore's real road network to find the spot that's fair to the whole group. You can watch the search spread across the island as it runs.

**Try it: [lepak-1vc.pages.dev](https://lepak-1vc.pages.dev)**

![lepak finding a meeting spot in Bishan for four friends](docs/screenshot.png)

<details>
<summary>Dark mode</summary>

![The same search in dark mode](docs/screenshot-dark.png)

</details>

## What it does

- **Two ways to choose a spot.**
  - *Fair for everyone*: nobody travels much longer than the rest. This keeps the longest trip as short as possible.
  - *Least travel*: the smallest total when you add everyone's trips together.
- **Real places.** The search only lands on malls, hawker centres, food courts and cafés, and shows a few close runners-up.
- **Up to 6 people.** Type an area, postal code or address, or tap the map.
- **Groups that save.** Sign in with Google and your groups save as you go. Send a link and friends add where they live themselves, without making an account.
- **Open in Google Maps** or share the spot with a link.
- Works on phones, in light and dark mode.

Times are drive times on OpenStreetMap roads with no traffic, not public transport.

## How it works

The search runs in your browser, not on a server. On first load the app downloads a compact road graph of Singapore (about 38,000 roads), and a Web Worker searches it.

- **Fair for everyone** runs one Dijkstra search from all friends at once over a shared heap. The first meeting point every friend reaches is the one with the shortest longest trip. Ties go to the lowest total. Edge weights are whole seconds, so ties are exact.
- **Least travel** runs a full Dijkstra from each friend, then picks the place with the smallest sum.
- The order the search reaches each road drives the animation on the map, drawn with canvas 2D.

The server side is small: Cloudflare Pages Functions with a D1 (SQLite) database for accounts, saved groups, invite links and friends, plus a proxy for OneMap address search that keeps the OneMap login on the server.

```mermaid
flowchart LR
  OSM[OpenStreetMap] --> P[pipeline/ Python]
  P -->|road graph, venues, basemap| D[web/public/data]
  D --> W[Web Worker search engine/]
  W --> UI[React app web/src]
  UI <-->|/api| F[Pages Functions web/functions]
  F --> DB[(D1 database)]
  F --> OM[OneMap address search]
```

## Repository layout

| Folder | What's in it |
|---|---|
| `web/` | The app: Vite + React + TypeScript + zustand (`src/`), Pages Functions (`functions/`), D1 schema (`migrations/`) |
| `web/functions-dev/` | Tests and dev tools for the Functions (Vitest, Wrangler) |
| `engine/` | The search engine that runs in the Web Worker, with tests checked against a Python reference |
| `pipeline/` | Python build of the road graph, venues and basemap from OpenStreetMap (osmnx, geopandas) |
| `shared/` | Data formats and API types shared by the pipeline, engine, app and Functions |
| `backend/` | The first FastAPI version of the OneMap proxy, replaced by Pages Functions and kept for reference |
| `mockup/` | The original design mockups |

Design notes and decisions are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Run it locally

You need Node 20+ and, to rebuild the map data, Python 3.12+. The built data in `web/public/data` is committed, so you can skip the pipeline.

```sh
cd web
npm install
npm run dev                # app on http://localhost:5173
```

Sign-in, saved groups and address search need the Functions running as well:

```sh
cd web/functions-dev && npm install
cd ..
cp .dev.vars.example .dev.vars          # add OneMap login for address search (optional)
npx wrangler d1 migrations apply lepak-db --local
npm run build && functions-dev/node_modules/.bin/wrangler pages dev   # API on http://localhost:8788
```

The dev server forwards `/api` to port 8788.

### Tests

```sh
cd web && npm test                      # app
cd web/functions-dev && npm test        # API, OneMap mocked
cd engine && npm install && npm test    # search engine
```

### Rebuild the map data

```sh
python -m venv .venv
.venv/Scripts/python -m pip install -r pipeline/requirements.txt   # bin/python on macOS/Linux
cd pipeline && ../.venv/Scripts/python -m lepak_pipeline.build
```

This downloads OpenStreetMap data for Singapore once, through the Overpass API, and writes fresh files to `web/public/data`.

## Deploy

The site runs on Cloudflare Pages:

```sh
cd web && npm run build
functions-dev/node_modules/.bin/wrangler pages deploy dist --project-name lepak
```

Set `ONEMAP_EMAIL` and `ONEMAP_PASSWORD` as secrets in the Cloudflare dashboard. Other settings are in `web/wrangler.toml`.

Database changes are in `web/migrations`. Apply new ones before deploying:

```sh
cd web && functions-dev/node_modules/.bin/wrangler d1 migrations apply lepak-db --remote
```

## Security

**Sign-in and sessions**
- Sign-in is Google only. The server checks each Google token's signature, issuer, audience and expiry before trusting it.
- The session cookie is `HttpOnly`, `Secure` and `SameSite=Lax`. The database keeps only a SHA-256 hash of each session token, never the token itself.

**Requests**
- Every change must come from the site's own origin with a JSON body, which blocks cross-site request forgery.
- Bodies over 16 KB are refused.

**Who sees what**
- Only the owner can see or change a group. Anyone else gets a plain 404, so they can't even tell it exists.
- Guests get a private member token, which lets them change only their own entry. Making a new invite link cuts off the old one.
- Before joining, an invite link shows names only. Places are shown only to people who joined.
- Friends see your name, picture and home, never your email.

**Input**
- Names, labels, places and meeting types are all checked on the server.
- Locations must be inside Singapore.
- Invisible and text-direction characters are stripped from names, so a name can't be blank or flipped.

**Rate limits**
- Each IP address may make 30 changes and 30 address searches a minute.
- The counts live in the database, so they hold across all of Cloudflare's servers.
- Searches that would call OneMap are also capped site-wide, so random searches can't skip the cache and use up the OneMap quota.

**Browser headers** (`web/public/_headers`)
- A Content-Security-Policy lets the page load scripts only from the site itself and Google sign-in.
- The site can't be put inside a frame on another site.
- HSTS, `nosniff`, a strict referrer policy and a Permissions-Policy with no camera, microphone or location.

**Secrets**
- The OneMap login is kept only in Cloudflare's encrypted secrets and local `.dev.vars`, which is git-ignored.
- The Google client ID and database ID in `wrangler.toml` are meant to be public. Neither one gives access on its own.

**Tested**
- The live site took a few thousand requests at up to about 1,500 a second, with no errors, and the rate limits held.
- On a local copy, two test accounts tried 34 attacks on each other's data, such as reading, editing or taking over groups, guest links and friends. All were blocked.
- Fuzzing covered bad input like NaN, huge numbers, places outside Singapore, `__proto__`, oversized text and control characters.
- `npm audit` reports no known vulnerabilities.

**Known limits**
- Each limit resets every minute, so a short burst right at the change of a minute can get about twice the limit through.
- On Cloudflare's free plan, a flood from many addresses can use up the daily request allowance. Moving to a custom domain lets Cloudflare's firewall rules stop that.
- Friends can see your home. Accept friend codes only from people you know.

## Data and credits

- Roads, places and map: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, under the [ODbL](https://opendatacommons.org/licenses/odbl/).
- Address search and the close-up map: [OneMap](https://www.onemap.gov.sg/) by the Singapore Land Authority.
- "Lepak" is Singapore and Malaysia slang for hanging out with friends.
