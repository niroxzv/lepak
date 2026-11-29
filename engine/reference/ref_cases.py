"""Reference cases on the REAL graph: writes engine/fixtures/real/cases.json (gitignored).

Same layout as the synthetic cases.json (see make_synthetic.py), so the Vitest suite reads both the
same way. Friends are drawn from a small pool of random SNAP nodes so each networkx Dijkstra on the
~300k-node graph is computed once and reused (about 3-6 s each).

    PY engine/reference/ref_cases.py --graph web/public/data --n 100
    PY engine/reference/ref_cases.py --graph web/public/data/graph.<hash>.bin.gz --venues web/public/data/venues.<hash>.json
"""
from __future__ import annotations

import argparse
import json
import random
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import ref  # noqa: E402

gf = ref.gf
DEFAULT_OUT = HERE.parent / "fixtures" / "real" / "cases.json"
CAT_SETS = ([["mall", "cafe"]] * 5 + [list(ref.VENUE_CATEGORIES), ["hawker"], ["food_court", "cafe"], [], ["mall"]])
SLACKS = [3000, 3000, 3000, 0, 600, 12000]


def resolve(graph: str, venues: str | None):
    """--graph may be a data folder (with manifest.json) or the graph file itself."""
    p = Path(graph)
    if p.is_dir():
        m = json.loads((p / "manifest.json").read_text(encoding="utf-8"))
        return p / m["files"]["graph"]["path"], p / m["files"]["venues"]["path"]
    if not venues:
        raise SystemExit("--venues is required when --graph is a file")
    return p, Path(venues)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--graph", required=True, help="data folder with manifest.json, or graph.bin(.gz)")
    ap.add_argument("--venues", help="venues.json (only when --graph is a file)")
    ap.add_argument("--n", type=int, default=100)
    ap.add_argument("--pool", type=int, default=36, help="distinct friend nodes (each costs one Dijkstra)")
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    a = ap.parse_args()

    gpath, vpath = resolve(a.graph, a.venues)
    t0 = time.time()
    g, venues = ref.load(gpath, vpath)
    solver = ref.Solver(g, venues)
    n = g.node_count
    print(f"loaded {n} nodes, {g.arc_count} arcs, {len(venues)} venues in {time.time() - t0:.1f}s", flush=True)

    rnd = random.Random(a.seed)
    snap = [u for u in range(n) if solver.flags[u] & gf.NODE_FLAG_SNAP]
    pool = rnd.sample(snap, min(a.pool, len(snap)))
    cache: dict[tuple, np.ndarray] = {}

    def field(seeds: list[list[int]]) -> np.ndarray:
        key = tuple(map(tuple, seeds))
        if key not in cache:
            d = solver.friend_dist([tuple(s) for s in seeds])
            cache[key] = np.fromiter((d[u] for u in range(n)), dtype=np.int64, count=n)
            print(f"  dijkstra {len(cache)} ({time.time() - t0:.0f}s)", flush=True)
        return cache[key]

    cases = []
    for ci in range(a.n):
        k = (ci % 6) + 1 if ci < 12 else [2, 2, 3, 3, 4, 4, 5, 6][ci % 8]
        nodes = [rnd.choice(pool) for _ in range(k)]
        if ci % 11 == 0 and k >= 2:
            nodes[1] = nodes[0]
        sources = [[[u, 0]] for u in nodes]
        if ci % 9 == 4:  # a friend with two seeds and offsets (not cached: costs one more Dijkstra)
            sources[0].append([rnd.choice(pool), rnd.randint(30, 900)])
        cats = CAT_SETS[ci % len(CAT_SETS)]
        slack = SLACKS[(ci // 3) % len(SLACKS)]
        dists = [field(s).tolist() for s in sources]
        cat_ok = {ref.VENUE_CATEGORIES.index(c) for c in cats}
        case = {"k": k, "src": sources, "cats": cats, "slack": slack}
        for rule in ("fair", "total"):
            r = solver.solve_from(dists, rule, slack, cat_ok)
            v = r["venue"]
            case[rule] = [r["meetNode"], r["meetMaxDs"], r["meetSumDs"], v["id"] if v else None,
                          [x["id"] for x in r["alts"]], r["spotNode"], r["trips"],
                          [v["maxDs"], v["sumDs"]] if v else None]
        cases.append(case)
        if len(cache) > 3 * a.pool:
            cache.clear()
    out = Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({"format": 1, "buildId": int(g.build_id), "cases": cases}, separators=(",", ":")), encoding="utf-8")
    print(f"wrote {len(cases)} cases to {out} in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
