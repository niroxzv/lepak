# Lepak architecture (v1)

Lead decisions for v1. Specialists build from this file and `TASKS.md`. The contract files in `shared/` win over any prose here if the two ever disagree. Report the mismatch to the lead; do not fix it yourself.

Status: decided 2026-11-28. Nothing has been built yet. Numbers marked *est.* are estimates that brief A must measure and report.

## User decisions (2026-11-28) — these override anything below

1. **Backend host: Cloudflare Pages Functions** (TypeScript, same origin as the site), not FastAPI on Render. Reason: the user asked for the cheaper and better option; Pages Functions run on the free Workers plan, don't sleep, and need no second host. Brief D verifies Cloudflare's current free limits and Pages Functions docs before building and notes them here.
2. **OneMap:** build the full proxy now. The user will register a OneMap account later; until `ONEMAP_EMAIL`/`ONEMAP_PASSWORD` are set, `/api/health` says `no_credentials` and the UI falls back to area list + pick on map.
3. **Google preview: the official Maps Embed API** (`VITE_MAP_PREVIEW=embed` with `VITE_GOOGLE_EMBED_KEY`). Until the user adds a key, the default is `mini` (our own vector close-up, as in the shared mockup). The legacy keyless embed is not used. When the user sets up keys, Claude writes `SETUP.md` with step-by-step instructions and official links (OneMap account, Google Cloud key restricted to the site's referrer, Cloudflare env vars).
4. **Venues:** a user setting chooses the kinds. Default `DEFAULT_VENUE_CATEGORIES = ["mall", "cafe"]` (`shared/data-files.ts`); hawker centres and food courts are opt-in. The worker's `SearchMsg.venueCategories` filters candidates; the pipeline still bakes all four kinds.

## 0. Key decisions

| # | Decision | Why |
|---|---|---|
| 1 | Search runs in the browser (Web Worker) on a pre-built road graph. There is no routing server. | No per-search server cost. The settle order drives the animation directly. It scales for free. |
| 2 | Fair rule: one shared-heap multi-source Dijkstra. The first MEET node settled by all k friends wins. Ties (same max) are broken by lowest sum, then lowest node id. Weights are integers. | This is provably minimax-optimal and stops early. Integer weights make ties exact and the Python comparison bit-exact. |
| 3 | "Least travel overall" rule: one full Dijkstra per friend, then argmin of the sum. Ties go to lowest max, then lowest id. | Min-sum needs the full distance fields. With 6 friends and about 50k nodes this is still under 100 ms. |
| 4 | Venues are pre-baked from OSM (malls, hawker centres, food courts, cafés) and re-scored by the same rule inside the worker. | Version 1 has no Google key. A runtime venue API would add a key, cost and latency. OSM venues re-scored in the worker are exact and cost nothing. |
| 5 | Data files are gzip-compressed by the pipeline (`*.bin.gz`). The browser unpacks them with `DecompressionStream`. | Static hosts often don't compress `application/octet-stream`. Pre-gzipping fixes the size whatever the host does. |
| 6 | One local projection (equirectangular, integer metres, u16) shared by every file. | Compact: 2 bytes per coordinate. Snapping and drawing work in plain metres, no reprojection at runtime. Error is under 0.05 %. |
| 7 | Drawing uses **canvas 2D**, not deck.gl. | The approved mockup is canvas 2D: thin roads, halos, side-by-side shared routes, two themes. About 60k segments draw fine in 2D. deck.gl would add about 400 KB+ of JS and WebGL failure modes on cheap phones, and would need the look rebuilt. |
| 8 | The frontend is Vite + React + TS with zustand state. The mockup's CSS is ported almost verbatim as plain CSS, keeping its class names. | Least drift from the approved design. No CSS framework to translate through. |
| 9 | A small FastAPI backend is **needed**: a OneMap search proxy that holds the OneMap login, refreshes the token, caches and rate-limits. Nothing else. | OneMap search now requires a token (verified below). The token comes from an email and password that must not ship to browsers. |
| 10 | Google, keyless: "Open in Google Maps" uses Maps URLs. The preview uses the legacy keyless embed (`maps.google.com/maps?...&output=embed`), switchable by env to the official Embed API (needs a key) or to our own canvas close-up. | This matches the mockup and needs no key. The legacy embed is unofficial and could stop working, so the switch is one env var. |
| 11 | Python is the existing `lepak/.venv` (Python 3.14.0 from `C:\Python314\python.exe`), installed with pip. No conda. | Verified 2026-11-28 with `pip install --dry-run --only-binary=:all:`. Binary wheels exist for osmnx 2.2.0, geopandas 1.2.0, pandas 3.1.1, pyogrio 0.13.0, pyproj 3.8.0, shapely 2.2.0, networkx 3.7, scipy 1.18.1, matplotlib 3.11.2, fastapi 0.165.0, pydantic 2.14.4, uvicorn 0.55.0, httpx 0.29.0, pytest 9.2.0 and respx 0.23.1. |

### Verified online (2026-11-28)

- **OneMap search needs a token.** A live `GET https://www.onemap.gov.sg/api/common/elastic/search?searchVal=...&returnGeom=Y&getAddrDetails=Y&pageNum=1` with no token returned `401 {"message":"Unauthorized"}`. The response does carry `Access-Control-Allow-Origin: *`. OneMap's official API docs (onemap.gov.sg/apidocs, Authentication and Search sections) say the following:
  - The token comes from `POST /api/auth/post/getToken` with an account email and password in the body.
  - "Each token is valid for 3 days". It does not auto-renew.
  - The token goes in the `Authorization` header.
  - An expired token returns **HTTP 200** with an `error` field and empty `results`.
  - Developers should not pass auth data in plain text.
  - Token users get a call limit "capped at 250" (the unit isn't stated on the page).
- **Maps URLs:** Google's docs say "You don't need a Google API key to use Maps URLs". The search format is `https://www.google.com/maps/search/?api=1&query=LAT%2CLNG`.
- **Maps Embed API:** "available at no charge", with no QPS or daily limits, but "you must include an API key". So the only keyless embed is the legacy, undocumented one.

## 1. Repo layout and ownership

```
lepak/
  ARCHITECTURE.md  TASKS.md  .gitignore  tsconfig.base.json      lead
  shared/                                                         lead (contract; read-only for briefs)
    graph-format.ts    binary layouts, projection, parsers, fetchGunzip
    graph_format.py    Python twin: writers/readers, same constants
    data-files.ts      manifest / basemap / venues / places JSON types
    protocol.ts        worker message protocol
    api.ts             backend HTTP contract
  pipeline/                                                       brief A
    requirements.txt  lepak_pipeline/  tests/
  data/raw/            osmnx cache, raw downloads (gitignored)    brief A
  web/public/data/     pipeline OUTPUT (committed)                brief A
  engine/                                                         brief B
    package.json  tsconfig.json  src/  test/  reference/  fixtures/
  web/  (everything except web/public/data/)                      brief C
    package.json  vite.config.ts  index.html  src/  .env.example
  backend/                                                        brief D
    requirements.txt  app/  tests/  .env.example  .python-version
  mockup/              approved visual spec (read-only)
```

There is no npm workspace, so there's no shared lockfile to fight over. `engine/` and `web/` each have their own `package.json` and lockfile. `engine/src` has **zero runtime dependencies**. `web` imports it as source through the Vite/TS alias `@engine` → `../engine/src`, plus `@shared` → `../shared`. Vite needs `server.fs.allow: [".."]`. The worker is loaded with `import EngineWorker from "@engine/worker.ts?worker"`.

Python code imports the contract by putting the repo root on `sys.path` (a two-line shim in the package `__init__`), then `from shared import graph_format as gf`. `shared/` stays a namespace package with no `__init__.py`.

TS relative imports use explicit `.ts` extensions and only erasable syntax (no `enum`, `namespace` or parameter properties). That keeps `node file.ts` working through Node 24's type stripping. Node 24.16 and npm 12.1 are installed.

## 2. Data pipeline (brief A)

### Source and download

- OpenStreetMap through osmnx 2.2 (Overpass). The place is `"Singapore"` (country relation), with `network_type="drive"`, `simplify=False` at first, `retain_all=True`.
- osmnx cache goes in `data/raw/osmnx-cache` (`ox.settings.cache_folder`), so re-runs don't hit Overpass. Downloading happens once, by hand, when the user asks. *est.* 50–150 MB of Overpass JSON.
- In the same run, also fetch features in the Singapore polygon:
  - `natural=coastline`
  - water: `natural=water`, `landuse=reservoir`, `waterway=riverbank`
  - parks: `leisure=park|nature_reserve|golf_course`, `landuse=forest|recreation_ground`, `natural=wood`
  - venues: `shop=mall`, `amenity=food_court|marketplace|cafe`
  - places: `place=town|suburb|quarter|neighbourhood`
  - the Jurong Island polygon (`place=island`, name "Jurong Island")
- A `--bbox minLon,minLat,maxLon,maxLat` dev flag builds a small area (for example Bishan to Toa Payoh) in seconds for quick iteration.

### Graph build (in this order)

1. **Weights on the unsimplified graph.** Arc time = length / speed(class) + node penalty at the head node.
   - Node penalty: +12 s if the head node is tagged `highway=traffic_signals`; else +3 s if it has 3 or more distinct neighbours; never on `motorway`/`motorway_link` arcs.
   - Effective speeds in km/h, meant to include ordinary flow and lights but not rush-hour traffic:

     | class | km/h | class | km/h |
     |---|---|---|---|
     | motorway | 70 | motorway_link | 40 |
     | trunk | 50 | trunk_link | 35 |
     | primary | 40 | primary_link | 30 |
     | secondary | 35 | secondary_link | 28 |
     | tertiary | 30 | tertiary_link | 25 |
     | unclassified | 25 | residential | 22 |
     | living_street | 10 | road / other | 20 |

     Take the first value when `highway` is a list. `maxspeed` tags are ignored: they're sparse in Singapore and free-flow limits overstate city speed.
2. **Simplify** with `ox.simplify_graph(G, edge_attr_aggs={"length": "sum", "travel_time": "sum"})`. If that parameter isn't available, sum the times by hand along each merged chain. Keep the edge `geometry`.
3. **Largest strongly connected component**: `ox.truncate.largest_component(G, strongly=True)`. Report how many nodes were dropped.
4. **Flags.**
   - A node gets `SNAP|MEET` unless all its incident arcs are `motorway`, `motorway_link` or `trunk_link`, or it lies inside Jurong Island (restricted access).
   - Check: the SNAP set must be ≥ 80 % of nodes.
5. **Segments.** Each undirected node pair plus geometry is one segment.
   - The `u→v` and `v→u` arcs of a two-way road share a segment. The arc whose direction is opposite to the stored geometry sets `SEG_DIR_BIT`.
   - Separately mapped carriageways stay separate segments.
   - Geometry is Douglas–Peucker simplified at 3 m in metres, then quantised to the u16 grid.
   - Segment class comes from `ROAD_CLASS`.
6. **Renumber** nodes by Morton code of (x, y), and segments by Morton code of their first point. Sort each node's arcs by target.
7. **Integer weights**: `ceil(seconds * 10)` as u16, minimum 1. Assert none would overflow (65535 ds ≈ 109 min).
8. **Write** `graph.bin` and `roads.bin` with `shared/graph_format.py` (`graph_to_bytes`, `roads_to_bytes`, `write_gz`). `buildId` = the run's unix time.

### Map shapes (`basemap.json`)

- **Land:**
  1. Closed coastline rings become island polygons.
  2. Merge the open coastline lines, polygonise them with the bbox boundary, and keep the face that contains Bishan (1.3508, 103.8485).
  3. Union, then clip to the Singapore admin polygon (this removes Johor).
  4. Simplify at 5 m and drop pieces under 2,000 m².
- **Water:** union of water features ≥ 5,000 m², simplified at 5 m.
- **Park:** union of park features ≥ 10,000 m², simplified at 8 m, clipped to land.
- Output is integer grid rings (see `shared/data-files.ts`).
- Check: a PNG preview (`python -m lepak_pipeline.preview`) must show Sentosa, Pulau Ubin, Pulau Tekong, Jurong Island, the reservoirs, the Central Catchment, and no Johor land.

### Venues (`venues.json`)

- **Category:**
  - `shop=mall` → `mall`.
  - `amenity=food_court|marketplace` whose name matches `/hawker|food cent(re|er)|market/i` → `hawker`.
  - Other `amenity=food_court` → `food_court`.
  - `amenity=cafe` → `cafe`.
- **Filtering:** keep named venues only. Ways and relations use their centroid. Drop anything in Jurong Island. Dedupe same name within 50 m, keeping the higher category.
- **Snapping:** nearest SNAP node (scipy `cKDTree` on grid metres). `walkSec = ceil(dist / 1.25)` (4.5 km/h). Drop venues over 600 s.
- *est.* 2–4k venues.

### Places (`places.json`)

- Named `place=town|suburb|quarter|neighbourhood` nodes inside land. Polygons use their representative point.
- Check that these names exist: Bishan, Tampines, Jurong East, Woodlands, Punggol, Queenstown, Toa Payoh.

### Output files (`web/public/data/`)

`manifest.json` plus `graph.<h8>.bin.gz`, `roads.<h8>.bin.gz`, `basemap.<h8>.json`, `venues.<h8>.json` and `places.<h8>.json`. `<h8>` is the first 8 hex characters of the file's sha256. The pipeline deletes older hashed files. All files share `buildId`. Formats: `shared/graph-format.ts` (byte layouts) and `shared/data-files.ts` (JSON).

### Byte layout summary (full spec in `shared/graph-format.ts`)

- **`graph.bin`:**
  - 64-byte header: `"LPKG"`, u16 version=1, u16 flags, u32 N, u32 A, u32 S, u32 weightUnitMs=100, u32 buildId, u32 0, 4×f64 projection.
  - Body, each section 4-byte aligned:

    ```
    nodeX u16[N] | nodeY u16[N] | nodeFlags u8[N] | arcOffset u32[N+1] | arcTarget u32[A] | arcWeight u16[A] | arcSeg u32[A]
    ```

  - Forward CSR, strongly connected, deciseconds, little-endian.
- **`roads.bin`:**
  - 32-byte header: `"LPKR"`, u16 version, u16 flags, u32 S, u32 P, u32 buildId, 12 bytes reserved.
  - Body:

    ```
    segClass u8[S] | segPtStart u32[S+1] | pts u16[2P] (interleaved x,y)
    ```

### Size targets

On the wire, for the first visit on a phone:

| file | target | hard cap | *est.* |
|---|---|---|---|
| graph.bin.gz | ≤ 1.0 MB | 1.5 MB | N 40–60k, A 90–130k → 1.5–2 MB raw |
| roads.bin.gz | ≤ 0.9 MB | 1.3 MB | S 50–70k, P 250–400k |
| basemap.json (host-compressed) | ≤ 250 KB | 400 KB | |
| venues + places | ≤ 150 KB | 250 KB | |
| **all data** | **≤ 2.3 MB** | **3 MB** | |
| JS + CSS bundle (gz) | ≤ 200 KB | 300 KB | |

If roads.bin.gz is over its cap, the escalation order is:

1. Raise DP tolerance to 5 m.
2. Drop `MINOR` geometry interior points under 15 m apart.
3. Only then ask the lead about a delta-encoded format v2.

### Licence

The OSM-derived files are a Derivative Database under ODbL 1.0. The manifest carries `attribution` and `licence`. The UI shows "© OpenStreetMap contributors" on the map. The data files are public anyway, which satisfies share-alike.

## 3. Search engine and worker (brief B)

### Module API (`engine/src`, pure TS, no DOM; runs in Node for tests)

```ts
// graph.ts
export { parseGraph } from "@shared/graph-format.ts";   // reuse, don't re-implement
// snap.ts
export interface SnapIndex { /* uniform grid, 200 m cells, SNAP nodes only */ }
export function buildSnapIndex(g: Graph): SnapIndex;
export function snapNearest(g: Graph, idx: SnapIndex, x: number, y: number, maxDistM: number): SnapHit | null;
// search.ts
export interface EngineVenues { node: Uint32Array; walkDs: Uint32Array; cat: Uint8Array; meta: Venue[] }
export interface SearchOutput { /* = ResultMsg minus type/reqId/ms, plus dist arrays for tests */ }
export function searchFair(g: Graph, venues: EngineVenues, sources: Seed[][], opts: { venueSlackDs: number; baseline: boolean }): SearchOutput;
export function searchTotal(g: Graph, venues: EngineVenues, sources: Seed[][], opts: { baseline: boolean }): SearchOutput;
// heap.ts — binary min-heap on growable typed arrays: key u32 (Ds), value u32 (friend*N + node)
// worker.ts — message loop implementing shared/protocol.ts
```

### Fair algorithm (normative)

- **State per friend i:** `dist_i` is a Uint32Array(N), initialised to 0xFFFFFFFF. `settled_i` is a Uint8Array(N). `parentArc_i` is an Int32Array(N), initialised to -1. There's one `cnt` Uint8Array(N) and one shared heap.
- **Start:** push every seed `(offsetDs, i*N+node)`.
- **Pop loop:**
  1. Pop `(d, i, u)`. If `settled_i[u]`, skip it.
  2. Set `settled_i[u] = 1` and record the event `(i, arcSeg[parentArc], checked)` if u has a parent.
  3. `cnt[u]++`. If `cnt[u] == k` and `u` has the MEET flag, `u` is a completion candidate with max = d.
  4. Relax the out-arcs: `checked++` for each arc to an unsettled head. Push if the new distance is strictly better.
- **Phase 1:**
  - The first candidate sets `T* = d`.
  - Keep popping while the heap's top key ≤ T* (still recording events and counting `checked`). Every candidate completed at key T* competes. The winner is the lowest `Σ_i dist_i[u]`, then the lowest u.
  - That winner is `meet`.
- **Why it's optimal:** keys pop in non-decreasing order, so node u completes exactly when its largest `dist_i[u]` pops. The first completion therefore has the smallest possible max. Integer keys make "same max" exact.
- **Phase 2 (venues):**
  - Keep popping, with no events and counted separately, until the heap's top key > T* + venueSlackDs (default 3000 = 5 min) or the heap is empty.
  - Now every node with `max_i dist_i ≤ T*+slack` is settled by all friends.
  - Venue candidates are the venues whose node is settled by all k. For each: `maxDs = max_i dist_i[node] + walkDs` and `sumDs = Σ_i dist_i[node] + k*walkDs`.
  - **Ranking:** `bucket(maxDs)` ascending, where `bucket(ds) = floor((ds + 300) / 600)` (whole minutes, integer maths in both TS and Python; never Python `round`), then category order (`mall, hawker, food_court, cafe`), then `sumDs`, then id.
  - The best is `venue`, the next 3 are `alternatives`. If there are no candidates, `venue = null` and the spot is `meet`.
- **Trips:** follow `parentArc_i` from `spot.node` back to a seed, reverse it, and emit `arcSeg` values in travel order.
- **Baseline** (if requested): k independent full Dijkstras that only count relaxations → `baselineChecked`.

### Total algorithm

1. Run k sequential full Dijkstras, recording events per friend in turn, with `checked` cumulative.
2. `meet` = argmin over MEET nodes of `Σ dist`, then lowest max, then id.
3. Venues are ranked over all venues by `bucket(sumDs)`, then category, then `maxDs`, then id.
4. `checked` = all relaxations. `baselineChecked = checked`.

### Rules

- `sources.length` is between 1 and 6. If two friends share a node, that's fine.
- Distances stay well below 2^32 (the island diameter is about 2 h = 72,000 Ds).
- Use no floats on the search path.
- *est.* worst case (6 friends at the corners) on a mid phone: fair < 150 ms, total < 400 ms with baseline.

### Snapping

- Uniform 200 m grid over SNAP nodes, searched ring by ring out to `maxDistM` (1500 by default).
- Nearest by Euclidean grid metres. Ties go to the lower id.
- v1 uses one seed per friend with offset 0. Edge snapping later only changes the seeds; the protocol already allows several.

### Worker (`engine/src/worker.ts`)

- On `init`: `fetchGunzip(graphUrl)` → `parseGraph`, fetch the venues JSON, check that `buildId` matches, build the snap index, then post `ready`. If anything fails, post `error{reqId:null, code:"load_failed"}`.
- Process messages one at a time. `search` supersedes any older request still waiting.
- Results transfer their typed-array buffers.
- *est.* event arrays: fair ≤ k·N entries, total = k·N entries (about 300k × 9 B ≈ 2.7 MB, transferred zero-copy).

### Testing against networkx

All weights are integers, so expected values match exactly.

- `engine/reference/ref.py` reads any `graph.bin` + `venues.json` (gz or not) through `shared/graph_format.py`. It builds an `nx.DiGraph` with integer weights and uses `nx.single_source_dijkstra_path_length` per friend. From those distances it computes, by brute force:
  - minimax meet with ties
  - min-sum meet with ties
  - the venue choice with the slack filter and ranking above
- `engine/reference/make_synthetic.py` writes fixtures with the shared writer: a grid-with-holes graph placed over Singapore, with oneways, random integer weights, random flags and about 50 venues. It writes a complete data set (graph, roads, basemap, venues, places, manifest) to `engine/fixtures/synthetic/`, plus `cases.json`: 300 random source sets, k = 1..6, including duplicates and the same node twice, with expected results. This fixture also lets the web brief run before real data exists.
- `engine/reference/ref_cases.py --graph web/public/data/... --n 100` writes `engine/fixtures/real/cases.json` (gitignored) once brief A has delivered.
- Vitest tests:
  - heap
  - parser on the fixtures
  - every case in `cases.json`: `meet.node`, `meet.maxDs`, `meet.sumDs`, `venue.id`, each trip's time
  - each trip's segments chain correctly from the seed to the spot, and the sum of arc weights equals `timeDs`
  - phase-1 events are in non-decreasing distance order
  - the real-graph cases, skipped when the file is absent
- Also a perf test that logs timings on the real graph.

## 4. Frontend (brief C)

### Structure (`web/src`)

```
main.tsx  App.tsx
styles/tokens.css        :root + [data-theme] tokens copied verbatim from mockup lines 15-19
styles/app.css           the rest of the mockup <style>, same class names, same media queries
theme/mapTheme.ts        MAP and PALETTE objects from the mockup + per-ROAD_CLASS widths
state/store.ts           zustand store (shape below)
data/loadData.ts         manifest → roads (fetchGunzip+parseRoads), basemap, places
engine/client.ts         wraps the worker: ready, snap(), search() → Promises, reqId, cancel
map/MapView.tsx          3 canvases (base, explore, route) + marks layer, like the mockup #stage
map/viewport.ts          fit-island, wheel/drag/pinch zoom-pan, screen<->grid transforms
map/drawBase.ts  map/drawExplore.ts  map/drawRoutes.ts (side-by-side offsets of shared segments)
map/Marks.tsx            friend dots + labels, meet mark with drop animation
panel/GroupPanel.tsx  panel/FriendRow.tsx  panel/PlaceField.tsx  panel/RulePicker.tsx
result/Headline.tsx (the .say block)  result/ResultCard.tsx  result/MapPreview.tsx
ui/TopBar.tsx  ui/MapButtons.tsx  ui/Toast.tsx
lib/api.ts (backend /api/search)  lib/google.ts (URLs)  lib/share.ts (hash)  lib/places.ts (nearest name)
```

### Carrying the mockup over (the visual spec is `mockup/index.html`)

- **Same everywhere:**
  - DOM structure and class names: `.bar .panel .sec .friend .say .chips .card .stats .gmap .actions .mapbtns .mark .toast`
  - tokens and the Archivo variable font (same Google Fonts link)
  - the theme script in `index.html` (`lepak-theme` in localStorage, otherwise follow the device)
  - colours `MAP` and `PALETTE`, sizes, transitions, the 760 px phone breakpoint with bottom-sheet panel and card, reduced-motion handling
- **Drawing:**
  - Real roads use `roads.bin` polylines. Motorway and trunk get the mockup's "fast" style. The rest get "road" style, with primary/secondary slightly heavier.
  - The land/water/park fill order matches the mockup.
  - Explore strokes use the mockup alpha and width, batched per friend per frame.
  - Routes use the mockup `strokeRoutes` logic: halo pass, then colour pass, with shared segments (keyed by seg id) offset side by side. Offsets apply to whole polylines (per-vertex normals).
- **Animation timing:** the same as `run()`, `traceRoutes()` and `showResult()`. Explore duration is `min(fair?4200:5600, 1400+E*0.3)` ms with ease-out, routes take 1000 ms, the card appears 400 ms after. Progress lives in refs, not React state.
- **Copy:**
  - Headline phases: "Where should we meet?" → "Searching from all N at once" / "Searching each friend in turn" with the live "<b>n</b> roads checked" chip → "Meet in <Area>" with chips "n roads checked" and "x% less work than one friend at a time" (fair) or "Every road searched for each friend" (total).
- **Card:**
  - Title: venue name, or the area when there's no venue.
  - Sub line: category and area, then the rule sentence from the mockup.
  - Stats: longest trip, gap, all together. Minutes include the walk.
  - Then the preview, "Open in Google Maps" and "Copy invite" ("Let's lepak at <venue>, <area>! <url>").
  - Fine print: "Drive times from OpenStreetMap roads, no traffic. © OpenStreetMap contributors".
- **Friend row:**
  - The mockup `<select>` becomes `PlaceField`. It keeps the same look (muted 13 px line under the name). Clicking it opens an inline combobox:
    - when empty, quick-picks of `places.json` towns and suburbs, filtered locally
    - OneMap results once 3+ characters are typed or a 6-digit postal code is entered (300 ms debounce, aborts stale requests, "Address search by OneMap" footer)
  - Choosing a result snaps it through the worker. If it's too far from a road, toast "That's too far from a road".
  - The pick-on-map pin button, remove button, 2–6 friends and the name input stay as in the mockup.
  - Pick on map: sea taps (outside the land polygons) give "That's the sea. Tap somewhere on land."; the label becomes the nearest place name.
  - Friend markers sit at the real address. If it's more than 30 m from the snapped node, a dashed connector joins them.
- **First visit** (no saved group and no hash): the mockup's demo group (Jun/Jurong East, Mei/Woodlands, Arif/Tampines, Kavya/Queenstown), auto-run once after 700 ms.
- **Additions not in the mockup** (keep them visually quiet):
  - zoom/pan: wheel, drag, pinch. During a gesture, CSS-transform the canvases; re-render on gesture end. The "fit" button returns to the island view.
  - an OSM attribution line bottom-left
  - a loading state while data downloads (headline "Loading Singapore's roads…" with a percent chip)

### State shape (zustand; render-frequency values stay out of it)

```ts
type PlaceRef = { label: string; sub?: string; lon: number; lat: number; source: "search" | "map" | "area" };
type Friend = { id: string; name: string; place: PlaceRef | null; snap: SnapHit | null };   // colour = index in PALETTE
interface AppState {
  theme: "dark" | "light";
  friends: Friend[];                 // 2..6
  rule: Rule;                        // "fair" | "total"
  travel: "car";                     // "MRT and bus" stays disabled
  phase: "loading" | "idle" | "placing" | "searching" | "animating" | "done" | "error";
  placingFriendId: string | null;
  data: { manifest: Manifest; roads: Roads; basemap: BasemapFile; places: PlacesFile } | null;
  engineReady: boolean;
  result: ResultMsg | null;          // plus derived area name, computed once
  cardOpen: boolean;
  toast: { text: string; sticky: boolean } | null;
  error: string | null;
}
```

Persistence:

- `friends` and `rule` are saved to `localStorage["lepak-group"]` (try/catch).
- The Share button copies a URL with `#g=<base64url JSON {v:1,r,f:[[name,lat,lon,label]]}>`. Lat/lon are rounded to 3 decimals (about 110 m) so homes aren't exact. The hash is never sent to a server.
- On load, a hash group wins over the saved one.

### Google

`lib/google.ts`:

- `openUrl(lat, lon)` → `https://www.google.com/maps/search/?api=1&query=${lat}%2C${lon}`
- `previewUrl(lat, lon)` depends on `VITE_MAP_PREVIEW`:
  - `mini` (default until the user adds a key) → our own vector close-up, as in the shared mockup
  - `embed` → `https://www.google.com/maps/embed/v1/place?key=${VITE_GOOGLE_EMBED_KEY}&q=${lat},${lon}&zoom=16`
  - `mini` → no iframe; draws the mockup's `drawMini` close-up from our data
- Dark theme keeps the mockup's CSS filter on the iframe.

## 5. Backend (brief D)

Cloudflare Pages Functions in `web/functions/api/` (TypeScript, Workers runtime), served from the same origin as the site. Locally: `npx wrangler pages dev` on port 8788, and the Vite dev server proxies `/api` there. Secrets (`ONEMAP_EMAIL`, `ONEMAP_PASSWORD`) live in Cloudflare env vars / `.dev.vars` (git-ignored).

- `GET /api/health` → `HealthResponse`.
- `GET /api/search?q=&page=` → `SearchResponse` (contract in `shared/api.ts`). It calls `https://www.onemap.gov.sg/api/common/elastic/search?searchVal=&returnGeom=Y&getAddrDetails=Y&pageNum=` with the `Authorization: <token>` header.
- **Token manager:**
  - Lazily `POST /api/auth/post/getToken` with `ONEMAP_EMAIL` and `ONEMAP_PASSWORD` from env.
  - Cache it until `expiry_timestamp - 6 h`.
  - On 401, or a 200 whose body has `error` mentioning the token, refresh once and retry.
  - One in-flight token promise per isolate prevents a stampede. Isolates are short-lived, so also cache the token in the Cache API (keyed by a fixed internal URL, never returned to clients) or a KV namespace if the free plan allows; pick one and say why.
  - Credentials and the token are never logged.
- **Normalising:**
  - `label` is the building name if it isn't `"NIL"`, else `"Blk <BLK_NO> <ROAD_NAME>"`, title-cased.
  - `sub` is the title-cased `ADDRESS`.
  - `postal` is null when OneMap gives `"NIL"`.
  - `LATITUDE`/`LONGITUDE` are parsed to floats, and results outside the Singapore bbox are dropped.
- **Cache:** Workers Cache API keyed by the normalised `(q.casefold().strip(), page)` URL, TTL `CACHE_TTL_S`=86400. Responses send `Cache-Control: public, max-age=86400`.
- **Rate limit:** per IP (`CF-Connecting-IP`) `RATE_PER_MIN`=30 and global `GLOBAL_PER_MIN`=200 (under OneMap's 250). Use Cloudflare's Workers rate-limiting binding if available on the free plan, else best-effort per-isolate buckets; state which. Over the limit → 429 with `Retry-After`.
- **CORS:** `ALLOWED_ORIGINS` (comma list), GET only.
- **Privacy:** don't log query text, only counts and latency.
- Same origin as the site, so no CORS is needed in production; allow `ALLOWED_ORIGINS` only for local dev.

Why not static-only: the OneMap token needs an account email and password, and OneMap's docs say not to expose them. Putting the token in the bundle would leak a 3-day credential and break every 3 days. Pick-on-map and the place quick-picks still work when the backend is down or cold, so the app degrades gracefully.

## 6. Config and env

| where | var | default | meaning |
|---|---|---|---|
| web `.env` | `VITE_API_BASE` | `""` | backend origin; empty = same origin (`/api` proxied to `http://localhost:8000` in dev) |
| web | `VITE_DATA_BASE` | `/data/` | where `manifest.json` lives (dev can point at the synthetic fixture) |
| web | `VITE_MAP_PREVIEW` | `mini` | `embed` \| `mini` (no legacy embed, user decision) |
| web | `VITE_GOOGLE_EMBED_KEY` | `""` | only used when preview = `embed` (referrer-restricted key) |
| backend `.env` | `ONEMAP_EMAIL`, `ONEMAP_PASSWORD` | none | OneMap API account (the user registers it; never committed) |
| backend | `ALLOWED_ORIGINS` | `http://localhost:5173` | CORS |
| backend | `RATE_PER_MIN`, `GLOBAL_PER_MIN`, `CACHE_TTL_S`, `CACHE_MAX`, `TRUST_PROXY` | 30, 200, 86400, 5000, 0 | limits |
| pipeline CLI | `--out`, `--cache`, `--bbox`, `--skip-download` | `web/public/data`, `data/raw`, none, off | build options |

Only `.env.example` files are committed.

### Commands (Windows; `PY` = `C:\Users\junyu\Local\lepak\.venv\Scripts\python.exe`)

```
PY -m pip install -r pipeline\requirements.txt -r backend\requirements.txt   (repo root, once)
cd pipeline && PY -m lepak_pipeline.build [--bbox ...]                        (Overpass download only when the user OKs it)
cd engine && npm install && npm test
cd web && npm install && npm run dev                                          (http://localhost:5173)
cd backend && PY -m uvicorn app.main:app --reload --port 8000
```

## 7. Test and check plan

- **A:**
  - pytest: format round trip, invariants (`Graph.validate`, SCC via networkx on the built file, weight bounds), required place names, venue counts per category, size budgets.
  - The preview PNG checked by eye.
  - `stats.json` printed: counts, sizes, the share of nodes dropped by the SCC step.
- **B:** Vitest on the synthetic cases (exact) and on the real cases once they exist, plus perf logs. No DOM.
- **C:**
  - `npm run typecheck`, `npm run build` (bundle size printed), and Vitest for `lib/` (share hash round trip, Google URLs, nearest place).
  - Browser checks against the mockup side by side at 1440×900, 1024×768 and 390×844, dark and light:
    - the panel, headline + chips, markers, the card docked right at ≥1100 px
    - phone bottom sheets
    - the full animation
    - pick on map, sea toast, address search with the backend mocked and live
  - Console clean.
- **D:** pytest with OneMap mocked by respx: token refresh on 401 and on the 200-with-error case, cache hits, rate limit 429, normalisation, CORS. Plus one live smoke script (`tests/live_smoke.py`, not in CI) that needs real credentials.
- **Lead integration review:**
  - The 5 drive-time sanity checks: Jurong East–Tampines, Woodlands–Marina Bay, Punggol–Queenstown, Changi Airport–Orchard, Bishan–Clementi. They should land within ±25 % of Google's typical off-peak drive times; otherwise tune the speed table.
  - The demo group's fair spot looks central.
  - Phone performance on a mid Android in Chrome remote debugging, if available.

## 8. Risks

1. **The OneMap account is needed.** Address search won't work until the user registers. Pick-on-map and quick-picks work without it.
2. **The legacy Google embed is undocumented.** It may break or show a consent wall. The fallback is one env switch (`mini`, or `embed` with a key).
3. **Free backend hosts sleep.** The first search after idle can take a long time. Mitigations: the frontend pings `/api/health` on load, and the place quick-picks work meanwhile.
4. **Speed realism.** There's no traffic or turn penalty, and the speed table is an assumption checked by the 5 sanity routes.
5. **Restricted or odd areas.** These are Jurong Island and airport airside. Expressway-only junctions are blocked by flags. Other private or military areas (Tekong, Tuas) aren't flagged in v1.
6. **Overpass download.** It's one-time and cached, and may rate-limit. Retry later; don't hammer it.
7. **`DecompressionStream`** needs Safari 16.4+. Older iOS gets a clear "update your browser" message.
8. **Event arrays.** "Total" for 6 friends is large (about 3 MB). It's fine once transferred, but drawing 300k strokes in 5.6 s on low-end phones may drop frames. If it does, batch more and skip frames.
9. **Coastline polygon building** is the most fragile pipeline step. The preview PNG is the guard.

## 9. Open questions for the user

1. Register a OneMap API account (email + password) for the backend? Needed for address search.
2. Backend host: Render (FastAPI as planned; free tier sleeps), or a Cloudflare/Vercel function next to the frontend (no cold start, but not FastAPI)?
3. Is it OK to ship the unofficial keyless Google embed in v1, knowing it might break? The alternative is our own close-up (`mini`) by default.
4. Venue mix: are mall, hawker, food court and café the right four, and should cafés rank last on ties as specified?
