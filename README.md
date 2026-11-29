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

## Data and credits

- Roads, places and map: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, under the [ODbL](https://opendatacommons.org/licenses/odbl/).
- Address search and the close-up map: [OneMap](https://www.onemap.gov.sg/) by the Singapore Land Authority.
- "Lepak" is Singapore and Malaysia slang for hanging out with friends.
