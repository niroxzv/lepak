"""Write a complete synthetic Lepak data set to engine/fixtures/synthetic/.

A jittered grid over Singapore with holes (lakes), one-way roads, tie-heavy integer weights,
mixed node flags, ~50 venues and 300 exact reference cases (ref.py). Deterministic: same seed,
same bytes. Output: manifest.json, graph/roads .bin.gz, basemap/venues/places .json (hash-named)
and cases.json. Stale files in the output folder are deleted.

    PY engine/reference/make_synthetic.py [--out DIR] [--seed N]

cases.json (compact, one entry per case):
    {"k", "src": [[[node, offsetDs], ...] per friend], "cats": [...], "slack",
     "fair": R, "total": R}
    R = [meetNode, meetMaxDs, meetSumDs, venueId|null, [altIds], spotNode, [tripTimeDs per friend],
         [venueMaxDs, venueSumDs]|null]
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import math
import random
import sys
from pathlib import Path

import networkx as nx
import numpy as np

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
sys.path.insert(0, str(REPO))
sys.path.insert(0, str(HERE))
from shared import graph_format as gf  # noqa: E402
import ref  # noqa: E402

BUILD_ID = 1_700_000_000  # fixed so the fixture is reproducible
STAMP = "2026-11-28T00:00:00Z"
COLS, ROWS = 88, 52
X0, X1, Y0, Y1 = 6000.0, 55000.0, 3000.0, 32000.0
N_CASES = 300
N_VENUES = 52

CLASS_KMH = {"MOTORWAY": 70, "PRIMARY": 40, "TERTIARY": 30, "MINOR": 22}
CAT_SETS = ([["mall", "cafe"]] * 5 + [list(ref.VENUE_CATEGORIES), ["hawker"], ["food_court", "cafe"], [], ["mall"],
                                      ["cafe", "hawker", "mall"]])
SLACKS = [3000, 3000, 3000, 0, 600, 12000]


def morton(x: int, y: int) -> int:
    code = 0
    for b in range(16):
        code |= ((x >> b) & 1) << (2 * b) | ((y >> b) & 1) << (2 * b + 1)
    return code


def ellipse(cx, cy, rx, ry, n=24, wobble=0.0, rnd=None):
    pts = []
    for i in range(n):
        a = 2 * math.pi * i / n
        r = 1 + (rnd.uniform(-wobble, wobble) if rnd else 0)
        pts += [int(cx + rx * r * math.cos(a)), int(cy + ry * r * math.sin(a))]
    return pts


def in_ellipse(x, y, cx, cy, rx, ry):
    return ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1


LAKES = [(33500, 10200, 3200, 2000), (28000, 15500, 1800, 2600), (41000, 23500, 2600, 1500)]
PARKS = [(36000, 12500, 5500, 3500), (14000, 26000, 3500, 2500)]


def build_roads_graph(rnd: random.Random):
    cell_x, cell_y = (X1 - X0) / (COLS - 1), (Y1 - Y0) / (ROWS - 1)
    pos: dict[tuple[int, int], tuple[int, int]] = {}
    for c in range(COLS):
        for r in range(ROWS):
            x = X0 + c * cell_x + rnd.uniform(-0.2, 0.2) * cell_x
            y = Y0 + r * cell_y + rnd.uniform(-0.2, 0.2) * cell_y
            if any(in_ellipse(x, y, *lk) for lk in LAKES):
                continue
            if rnd.random() < 0.05:  # random missing intersections
                continue
            pos[(c, r)] = (int(x), int(y))

    def road_class(c, r, horizontal):
        line = r if horizontal else c
        if line % 16 == 8:
            return "MOTORWAY"
        if line % 8 == 4:
            return "PRIMARY"
        if line % 2 == 0:
            return "TERTIARY"
        return "MINOR"

    # undirected edges: (a, b, class, oneway) with oneway in {0 two-way, 1 a->b, -1 b->a}
    edges = []
    for (c, r) in pos:
        for dc, dr, horiz in ((1, 0, True), (0, 1, False)):
            nb = (c + dc, r + dr)
            if nb not in pos:
                continue
            cls = road_class(c, r, horiz)
            if cls in ("MINOR", "TERTIARY") and rnd.random() < 0.09:
                continue  # missing street
            one = 0
            if cls in ("MINOR", "TERTIARY") and rnd.random() < 0.12:
                one = rnd.choice((1, -1))
            edges.append(((c, r), nb, cls, one))
    keys = list(pos)
    for _ in range(90):  # a few diagonal shortcuts
        c, r = rnd.choice(keys)
        nb = (c + 1, r + 1)
        if nb in pos:
            edges.append(((c, r), nb, "TERTIARY", 0))

    idx = {k: i for i, k in enumerate(pos)}
    D = nx.DiGraph()
    for ei, (a, b, cls, one) in enumerate(edges):
        ua, ub = idx[a], idx[b]
        (xa, ya), (xb, yb) = pos[a], pos[b]
        base = math.hypot(xa - xb, ya - yb) / (CLASS_KMH[cls] / 3.6) * 10  # deciseconds
        for (u, v, ok) in ((ua, ub, one >= 0), (ub, ua, one <= 0)):
            if not ok:
                continue
            w = int(math.ceil(base * rnd.choice((1.0, 1.0, 1.0, 1.15, 1.4)) + rnd.choice((0, 0, 30, 30, 120))))
            if rnd.random() < 0.6:  # quantise to 3 s: lots of exact ties
                w = int(math.ceil(w / 30) * 30)
            D.add_edge(u, v, w=max(1, min(w, 60000)), e=ei)
    core = max(nx.strongly_connected_components(D), key=len)
    D = D.subgraph(sorted(core)).copy()
    return pos, edges, idx, D


def make(seed: int, out: Path):
    rnd = random.Random(seed)
    pos, edges, idx, D = build_roads_graph(rnd)
    inv = {i: k for k, i in idx.items()}
    order = sorted(D.nodes, key=lambda u: (morton(*pos[inv[u]]), u))  # Morton order of (x, y)
    new_id = {u: i for i, u in enumerate(order)}
    N = len(order)
    nxs = np.array([pos[inv[u]][0] for u in order], dtype=np.uint16)
    nys = np.array([pos[inv[u]][1] for u in order], dtype=np.uint16)

    # one segment per surviving undirected edge; geometry direction random so DIR bits get used
    seg_edges = sorted({d["e"] for _, _, d in D.edges(data=True)})
    seg_geo = {}
    for ei in seg_edges:
        a, b, _cls, _one = edges[ei]
        ua, ub = new_id[idx[a]], new_id[idx[b]]
        if rnd.random() < 0.5:
            ua, ub = ub, ua
        p0, p1 = (int(nxs[ua]), int(nys[ua])), (int(nxs[ub]), int(nys[ub]))
        pts = [p0]
        if rnd.random() < 0.4:
            pts.append(((p0[0] + p1[0]) // 2 + rnd.randint(-60, 60), (p0[1] + p1[1]) // 2 + rnd.randint(-60, 60)))
        pts.append(p1)
        seg_geo[ei] = (ua, ub, pts)
    seg_order = sorted(seg_edges, key=lambda ei: (morton(*seg_geo[ei][2][0]), ei))
    seg_id = {ei: i for i, ei in enumerate(seg_order)}
    S = len(seg_order)
    seg_class = np.array([gf.ROAD_CLASS[edges[ei][2]] for ei in seg_order], dtype=np.uint8)
    starts, flat = [0], []
    for ei in seg_order:
        pts = seg_geo[ei][2]
        flat += [c for p in pts for c in p]
        starts.append(starts[-1] + len(pts))
    roads = gf.Roads(BUILD_ID, seg_class, np.array(starts, dtype=np.uint32), np.array(flat, dtype=np.uint16))

    adj = [[] for _ in range(N)]
    cls_of = [set() for _ in range(N)]
    for u, v, d in D.edges(data=True):
        nu, nv, ei = new_id[u], new_id[v], d["e"]
        bit = 0 if nu == seg_geo[ei][0] else gf.SEG_DIR_BIT
        adj[nu].append((nv, d["w"], seg_id[ei] | bit))
        cls_of[nu].add(edges[ei][2])
        cls_of[nv].add(edges[ei][2])
    offs, tgt, wts, sgs = [0], [], [], []
    for u in range(N):
        adj[u].sort(key=lambda t: t[0])
        for v, w, s in adj[u]:
            tgt.append(v); wts.append(w); sgs.append(s)
        offs.append(len(tgt))

    # flags: motorway-only nodes can't snap or meet (like the real pipeline); the rest are mostly
    # SNAP|MEET with a few restricted / SNAP-only / MEET-only so the engine tests both bits apart.
    flags = np.full(N, 3, dtype=np.uint8)
    for u in range(N):
        if cls_of[u] == {"MOTORWAY"}:
            flags[u] = 0
        else:
            r = rnd.random()
            flags[u] = 0 if r < 0.04 else 1 if r < 0.08 else 2 if r < 0.11 else 3
    graph = gf.Graph(BUILD_ID, S, nxs, nys, flags, np.array(offs, dtype=np.uint32), np.array(tgt, dtype=np.uint32),
                     np.array(wts, dtype=np.uint16), np.array(sgs, dtype=np.uint32))
    graph.validate()
    roads.validate()

    # venues (all on SNAP nodes; a few share a node)
    snap_nodes = [u for u in range(N) if flags[u] & 1]
    kinds = ["Mall", "Hawker Centre", "Food Court", "Cafe"]
    names, cats, vx, vy, vnode, walk, osm = [], [], [], [], [], [], []
    for i in range(N_VENUES):
        u = vnode[-1] if (i % 9 == 8) else rnd.choice(snap_nodes)
        cat = (i // 7) % 4 if i % 7 == 6 else rnd.choices(range(4), weights=[3, 3, 2, 4])[0]
        names.append(f"Synthetic {kinds[cat]} {i}")
        cats.append(cat); vnode.append(u); walk.append(rnd.choice((0, 30, 60, 90, 120, 300, 480, 600)))
        osm.append(f"n{900000 + i}")
        vx.append(int(nxs[u]) + rnd.randint(-40, 40)); vy.append(int(nys[u]) + rnd.randint(-40, 40))
    venues = {"format": 1, "buildId": BUILD_ID, "name": names, "cat": cats, "x": vx, "y": vy, "node": vnode,
              "walkSec": walk, "osm": osm}

    # places: real names at real coordinates so area names look plausible
    real = [("Bishan", 1.3508, 103.8485, 0), ("Toa Payoh", 1.3343, 103.8563, 0), ("Tampines", 1.3496, 103.9568, 0),
            ("Jurong East", 1.3329, 103.7436, 0), ("Woodlands", 1.4382, 103.7890, 0), ("Punggol", 1.4043, 103.9021, 0),
            ("Queenstown", 1.2942, 103.7861, 0), ("Orchard", 1.3048, 103.8318, 1), ("Clementi", 1.3151, 103.7650, 1),
            ("Bedok", 1.3236, 103.9273, 0), ("Yishun", 1.4304, 103.8354, 0), ("Hougang", 1.3612, 103.8863, 1),
            ("Serangoon", 1.3554, 103.8679, 1), ("Pasir Ris", 1.3721, 103.9474, 0), ("Bukit Batok", 1.3490, 103.7496, 1),
            ("Sengkang", 1.3868, 103.8914, 0), ("Geylang", 1.3201, 103.8918, 1), ("Novena", 1.3204, 103.8438, 2)]
    pxy = [gf.lonlat_to_xy(lon, lat) for _n, lat, lon, _k in real]
    places = {"format": 1, "buildId": BUILD_ID, "name": [r[0] for r in real], "kind": [r[3] for r in real],
              "x": [int(p[0]) for p in pxy], "y": [int(p[1]) for p in pxy]}

    basemap = {"format": 1, "buildId": BUILD_ID,
               "land": [[ellipse(30500, 17500, 26000, 15800, n=48, wobble=0.04, rnd=rnd)]],
               "water": [[ellipse(*lk[:2], lk[2], lk[3], n=20)] for lk in LAKES],
               "park": [[ellipse(*pk[:2], pk[2], pk[3], n=20)] for pk in PARKS]}

    out.mkdir(parents=True, exist_ok=True)
    for old in out.iterdir():
        if old.is_file():
            old.unlink()
    files = {}

    def emit(kind, ext, blob):
        sha = hashlib.sha256(blob).hexdigest()
        name = f"{kind}.{sha[:8]}.{ext}"
        (out / name).write_bytes(blob)
        files[kind] = {"path": name, "bytes": len(blob), "sha256": sha}

    emit("graph", "bin.gz", gzip.compress(gf.graph_to_bytes(graph), compresslevel=9, mtime=0))
    emit("roads", "bin.gz", gzip.compress(gf.roads_to_bytes(roads), compresslevel=9, mtime=0))
    for kind, obj in (("basemap", basemap), ("venues", venues), ("places", places)):
        emit(kind, "json", json.dumps(obj, separators=(",", ":")).encode())
    manifest = {
        "format": 1, "buildId": BUILD_ID, "builtAt": STAMP, "osmDataAt": STAMP,
        "attribution": "Synthetic test data (no OpenStreetMap)", "licence": "CC0-1.0",
        "bbox": {"minX": int(nxs.min()), "minY": int(nys.min()), "maxX": int(nxs.max()), "maxY": int(nys.max())},
        "counts": {"nodes": N, "arcs": graph.arc_count, "segs": S, "points": roads.point_count,
                   "venues": N_VENUES, "places": len(real)},
        "files": files,
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=1) + "\n", encoding="utf-8")

    g2, v2 = ref.load(out / files["graph"]["path"], out / files["venues"]["path"])
    cases = make_cases(rnd, ref.Solver(g2, v2), g2)
    (out / "cases.json").write_text(
        json.dumps({"format": 1, "buildId": BUILD_ID, "cases": cases}, separators=(",", ":")), encoding="utf-8")
    return manifest, len(cases)


def make_cases(rnd: random.Random, solver: ref.Solver, g) -> list:
    N = g.node_count
    dist_cache: dict = {}
    cases = []
    for ci in range(N_CASES):
        k = (ci % 6) + 1 if ci < 24 else [1, 2, 2, 3, 3, 3, 4, 4, 5, 6][ci % 10]
        nodes = [rnd.randrange(N) for _ in range(k)]
        if ci % 11 == 0 and k >= 2:
            nodes[1] = nodes[0]  # two friends on the same node
        if ci % 17 == 0 and k >= 3:
            nodes = [nodes[0]] * k  # everyone on one node
        if ci % 13 == 0 and k >= 2:
            nodes[-1] = nodes[0]
        sources = [[[n, 0]] for n in nodes]
        if ci % 7 == 3:  # friends with several seeds and offsets
            for i in range(k):
                if rnd.random() < 0.6:
                    for _ in range(rnd.randint(1, 3)):
                        sources[i].append([rnd.randrange(N), rnd.randint(0, 900)])
        cats = CAT_SETS[ci % len(CAT_SETS)]
        slack = SLACKS[(ci // 3) % len(SLACKS)]
        dists = []
        for s in sources:
            key = tuple(map(tuple, s))
            if key not in dist_cache:
                dist_cache[key] = solver.friend_dist([tuple(t) for t in s])
            dists.append(dist_cache[key])
        cat_ok = {ref.VENUE_CATEGORIES.index(c) for c in cats}
        case = {"k": k, "src": sources, "cats": cats, "slack": slack}
        for rule in ("fair", "total"):
            r = solver.solve_from(dists, rule, slack, cat_ok)
            v = r["venue"]
            case[rule] = [r["meetNode"], r["meetMaxDs"], r["meetSumDs"], v["id"] if v else None,
                          [a["id"] for a in r["alts"]], r["spotNode"], r["trips"],
                          [v["maxDs"], v["sumDs"]] if v else None]
        cases.append(case)
    return cases


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=str(REPO / "engine" / "fixtures" / "synthetic"))
    ap.add_argument("--seed", type=int, default=20261128)
    a = ap.parse_args()
    out = Path(a.out)
    manifest, nc = make(a.seed, out)
    total = 0
    for f in sorted(out.iterdir()):
        print(f"{f.name:34s} {f.stat().st_size:8d} B")
        total += f.stat().st_size
    c = manifest["counts"]
    print(f"nodes={c['nodes']} arcs={c['arcs']} segs={c['segs']} points={c['points']} venues={c['venues']} cases={nc}")
    print(f"total {total} B ({total / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
