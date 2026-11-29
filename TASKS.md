# Lepak v1 work briefs

Each brief is self-contained. Read `ARCHITECTURE.md` (the section named in the brief) and the `shared/` files first.

## Rules for every brief

- **Ownership.** Only touch the files your brief owns. `shared/`, `ARCHITECTURE.md`, `TASKS.md`, `tsconfig.base.json`, `.gitignore` and `mockup/` are read-only. If the contract looks wrong or is missing something, stop and report it to the lead with a proposed change. Never work around it locally.
- **Python** is `C:\Users\junyu\Local\lepak\.venv\Scripts\python.exe` (3.14.0). Install your requirements into it. No conda.
- **Node** is 24.16, npm 12.1. Each npm package keeps its own lockfile.
- **No commits, no deploys, no Claude co-author lines anywhere.** No long downloads or GPU work unless the user OKs it. The OSM download in brief A is user-gated, see below.
- **Hand back:** a short report with what was built, the commands you ran and their real output (tests, sizes, timings), what's untested, and any contract questions.

## Parallel plan

```
start ──┬── A  data pipeline ───────────────────────────┐
        ├── B  engine + worker + reference tests ──┐    │
        │      (B1 synthetic fixture first, ~early) │    │
        ├── C  frontend (UI shell now; map on B1;   ├────┴── C-int: real data + real worker  ── lead review
        │      worker on B done)                   │
        └── D  backend (independent) ──────────────┘ (C uses D's API; mocks it until then)
```

- A, B, C and D start at the same time. Nobody's files overlap.
- C has no blocking dependency at the start. It builds the panel, card, headline, theming and phone sheets from the mockup first. It switches to B's synthetic fixture as soon as B1 lands (`engine/fixtures/synthetic/`), and to the real worker when B is done.
- **C-int** is the last step of brief C, run once A and B have both delivered.

## A. Data pipeline

**Owner of:** `pipeline/**`, `data/raw/**`, `web/public/data/**`.

**Read:** ARCHITECTURE §2, `shared/graph_format.py`, `shared/graph-format.ts` (the byte layout comments), `shared/data-files.ts`.

**Inputs:**
- OpenStreetMap through osmnx 2.2 (Overpass).
- The writers in `shared/graph_format.py`. Import them via a repo-root `sys.path` shim in `pipeline/lepak_pipeline/__init__.py`.

**Build:**
- `pipeline/requirements.txt`: osmnx, networkx, numpy, shapely, geopandas, scipy, matplotlib, pytest, with versions pinned to what installs (verified wheels: osmnx 2.2.0, geopandas 1.2.0, scipy 1.18.1, matplotlib 3.11.2).
- `pipeline/lepak_pipeline/`:
  - `config.py`: speed table, penalties, tolerances, thresholds, all exactly as in §2.
  - `download.py`: osmnx fetches with the cache in `data/raw/osmnx-cache`.
  - `graph.py`: weights, simplify, SCC, flags, segments, renumber, integer weights.
  - `shapes.py`: land, water, park.
  - `venues.py`, `places.py`.
  - `write.py`: hashed names, manifest, deleting old files.
  - `build.py`: CLI with `--out`, `--cache`, `--bbox`, `--skip-download`. Prints `stats.json` to stdout and writes it to `pipeline/out/`.
  - `preview.py`: PNG of land, water, park and roads by class, plus venue dots, written to `pipeline/out/preview.png`.
- `pipeline/tests/`: pytest checks.

**Download gate:** develop and test first with `--bbox 103.83,1.33,103.87,1.36` (Bishan and Toa Payoh, a small Overpass query). Run the full-Singapore download only after the lead or user says go, and run it once. The cache makes re-runs offline.

**Outputs:** `web/public/data/manifest.json`, `graph.<h8>.bin.gz`, `roads.<h8>.bin.gz`, `basemap.<h8>.json`, `venues.<h8>.json`, `places.<h8>.json`, all with one `buildId`.

**Acceptance:**
1. `PY -m pytest pipeline/tests` passes. It covers:
   - `read_graph`/`read_roads` round trip
   - `Graph.validate()` and `Roads.validate()`
   - strong connectivity of the written graph, rebuilt in networkx from the file
   - every arc's segment exists, and segment endpoints equal the arc's node coordinates (±1 m) in the direction the DIR bit says
   - weights ≥ 1 and in Ds
   - at least 80 % SNAP nodes
   - all JSON files match `shared/data-files.ts` field-for-field, with the same `buildId` everywhere
   - the required place names exist
   - every venue `node` has the SNAP flag
2. Full-island build: sizes are within the §2 targets (report each file's wire size), or you report which cap was missed and by how much after the escalation steps.
3. `preview.png` shows Sentosa, Ubin, Tekong, Jurong Island and the reservoirs, and no Johor land. Attach the path.
4. Report N, A, S, P, venue counts per category, place count, nodes dropped by the SCC step, and build time.
5. Running twice on the cache gives byte-identical outputs (deterministic ordering, gzip mtime 0).

## B. Search engine, worker and reference tests

**Owner of:** `engine/**`.

**Read:** ARCHITECTURE §3 (normative algorithm), `shared/protocol.ts`, `shared/graph-format.ts`, `shared/data-files.ts`, and the mockup's `searchTogether`/`searchOneByOne` (lines 270–296) for intent.

**Build:**
- `engine/package.json`: dev dependencies `typescript` and `vitest` only. Scripts: `test`, `typecheck`.
- `engine/tsconfig.json`: extends `../tsconfig.base.json`, `lib: ["ES2022","WebWorker"]`, includes `src`, `test` and `../shared`.
- `engine/src/`: `heap.ts`, `snap.ts`, `search.ts` (`searchFair`, `searchTotal`, venue ranking, trips), `venues.ts` (VenuesFile → EngineVenues), `worker.ts` (protocol loop), `index.ts` (re-exports for tests and the web app). No runtime dependencies. Use `parseGraph` and `fetchGunzip` from `@shared` (relative import `../../shared/graph-format.ts`).
- `engine/reference/` (Python, run with PY):
  - `ref.py`: the networkx brute-force reference described in §3.
  - `make_synthetic.py`: writes a complete synthetic data set to `engine/fixtures/synthetic/` using the shared writers. That's manifest, graph, roads, basemap (a rough island polygon and a couple of lakes), venues, places and `cases.json`. Grid over Singapore, about 3–5k nodes, oneways, holes, integer weights.
  - `ref_cases.py`: real-graph cases to `engine/fixtures/real/cases.json`.
  - `requirements.txt`: networkx, numpy.
- `engine/test/`: Vitest suites as in §3.

**Milestone B1 (deliver first and report it early):**
- `make_synthetic.py` and the committed `engine/fixtures/synthetic/` (keep it under 300 KB).
- `worker.ts` able to init and answer `snap` and `search` on it, even before the full test suite.
- That unblocks brief C.

**Acceptance:**
1. `npm test` passes, with exact equality on all synthetic cases for: `meet.node`, `meet.maxDs`, `meet.sumDs`, `venue?.id`, alternatives ids, and per-trip `timeDs`. Also checked: trip segment chains are valid and their weights sum to `timeDs`; phase-1 event distances are non-decreasing; `checked ≤ baselineChecked` for fair.
2. `npm run typecheck` is clean.
3. When A's data exists: real-graph cases (100) pass. Report a timing table for k = 2, 4, 6 on both rules, from Node.
4. The worker follows `shared/protocol.ts` exactly. Typed arrays go as transferables. A newer `search` supersedes an older pending one. Init failure posts `error` with `reqId: null`.
5. No floats on the search path, and no allocation per pop: preallocated typed arrays, growable heap.

## C. Frontend app

**Owner of:** `web/**` except `web/public/data/**`.

**Read:** the whole of `mockup/index.html` (this is the visual and behavioural spec), ARCHITECTURE §4 and §6, `shared/*.ts`.

**Build:**
- Vite + React 18/19 + TS app as laid out in §4.
- `web/package.json` dependencies: react, react-dom, zustand. Dev dependencies: vite, @vitejs/plugin-react, typescript, vitest.
- `vite.config.ts`:
  - aliases `@engine` → `../engine/src` and `@shared` → `../shared`
  - `server.fs.allow: [".."]`
  - `/api` proxy to `http://localhost:8000`
  - dev-only middleware so that `VITE_DATA_BASE=/data-synthetic/` serves `../engine/fixtures/synthetic/`
- `web/tsconfig.json` extends the base with `lib: ["ES2022","DOM","DOM.Iterable"]`.
- `.env.example` with the §6 vars.
- `index.html`: the mockup's head (font links, theme script), with the title "Lepak: where should we meet?".

**Order of work:**
1. Shell, panel, headline, card, toast, map buttons, theming and phone sheets, ported from the mockup with no map data. Compare against the mockup screenshot by screenshot.
2. Map rendering, pan/zoom, pick on map, place names, and the explore/route animation on the synthetic fixture with the B1 worker.
3. PlaceField with a mocked `/api/search`, then the real backend D.
4. **C-int:** switch to the real `web/public/data/` once A has delivered, and tune road widths per class so the island view matches the mockup's density.

**Acceptance:**
1. `npm run typecheck` and `npm run build` are clean. Report the gzipped JS+CSS size (target ≤ 200 KB).
2. Vitest on `lib/` passes: share hash round trip, Google URLs, nearest place.
3. Side-by-side screenshots against the mockup at 1440×900, 1024×768 and 390×844, in dark and light. Same layout, tokens, type and spacing; panel sections; chips; marks; the card docked right at ≥ 1100 px and next to the spot below that; phone bottom sheets.
4. Behaviour matches the mockup:
   - demo auto-run on first visit
   - add and remove friends (2–6)
   - rename (label updates live)
   - the rule switch resets
   - run again, fit, Escape closes the card or stops placing
   - copy invite and share link (with toasts)
   - the theme toggle repaints the map
   - reduced motion skips the animations
5. Real-data run (C-int): all 4 demo friends, the 390 px phone view, a full animation without long stalls (report the frame drops you see), and the Google preview loading. Console clean.
6. No secrets in the bundle. The only third-party origins are fonts.googleapis.com, fonts.gstatic.com, Google Maps (iframe and links), and the backend.

## D. Backend (OneMap proxy on Cloudflare Pages Functions)

**Owner of:** `web/functions/**`, `web/wrangler.toml`, `web/.dev.vars.example`, and the function tests and tooling under `web/functions-dev/` (never inside `web/functions/`: Pages turns every file there into a route). Brief C must not touch these. (`backend/` is no longer used; leave it empty.)

**Read:** ARCHITECTURE "User decisions" and §5, §6, `shared/api.ts` (response shapes; the header still says FastAPI, the shapes are what count).

**First:** check Cloudflare's current docs for Pages Functions, Workers free-plan limits, the Cache API and the rate-limiting binding. Write what you verified (with links and the date) at the top of `web/functions/README.md`.

**Build:**
- `web/functions/api/health.ts`, `web/functions/api/search.ts`, shared helpers in `web/functions/_lib/` (token manager, OneMap client, normalising, cache, rate limit, errors in the `ApiError` shape).
- `web/wrangler.toml` for Pages (`pages_build_output_dir = "dist"`), `web/.dev.vars.example` with the env names and no values.
- Tests with vitest (Workers pool via `@cloudflare/vitest-pool-workers`, or plain vitest with a mocked `fetch` and Cache if the pool won't install), OneMap mocked.
- `web/functions/README.md`: how to run locally and which env vars to set in Cloudflare.

**Acceptance:**
1. Tests pass with OneMap mocked, covering: lazy token fetch and reuse; refresh on 401 and on the 200-with-`error` expired body, one retry; concurrent requests make one token fetch; normalisation (`NIL` building, `NIL` postal, out-of-bbox dropped); query validation (400); 429 with `Retry-After`; cache hit skips upstream; `/api/health` = `no_credentials` without env.
2. `tsc --noEmit` clean for the functions.
3. No credential, token or query text is logged.
4. A live smoke test exists and is skipped unless `ONEMAP_EMAIL` is set. Don't run it.
5. Don't install anything into `web/package.json` that C owns without telling the lead: put function dev dependencies in `web/functions-dev/package.json` if you can, otherwise list exactly what you added to `web/package.json` in your report.

## Lead review (after A–D)

The lead reviews the diffs only, per brief, against the acceptance lists:
- the 5 drive-time sanity routes (§7)
- the size budget table
- a phone check
- open questions settled with the user before deploy (phase 6, which needs a separate OK)
