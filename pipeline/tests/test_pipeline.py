import gzip
import hashlib
import json
import re

import networkx as nx
import numpy as np
import pytest
from scipy.sparse import csr_matrix
from scipy.sparse.csgraph import connected_components

from lepak_pipeline.graph import morton
from lepak_pipeline.places import missing_required
from shared import graph_format as gf

SHA_NAME = re.compile(r"^(graph|roads)\.[0-9a-f]{8}\.bin\.gz$|^(basemap|venues|places)\.[0-9a-f]{8}\.json$")


def load(d):
    m = json.loads((d / "manifest.json").read_text(encoding="utf-8"))
    g = gf.read_graph(d / m["files"]["graph"]["path"])
    r = gf.read_roads(d / m["files"]["roads"]["path"])
    j = {k: json.loads((d / m["files"][k]["path"]).read_text(encoding="utf-8")) for k in ("basemap", "venues", "places")}
    return m, g, r, j


def test_roundtrip_and_validate(dataset):
    d, _ = dataset
    m, g, r, _ = load(d)
    gb = gzip.decompress((d / m["files"]["graph"]["path"]).read_bytes())
    rb = gzip.decompress((d / m["files"]["roads"]["path"]).read_bytes())
    assert gf.graph_to_bytes(g) == gb and gf.roads_to_bytes(r) == rb
    g.validate()
    r.validate()
    assert g.seg_count == r.seg_count


def test_strongly_connected(dataset):
    d, _ = dataset
    _, g, _, _ = load(d)
    n = g.node_count
    src = np.repeat(np.arange(n), np.diff(g.arc_offset.astype(np.int64)))
    G = nx.DiGraph()
    G.add_nodes_from(range(n))
    G.add_edges_from(zip(src.tolist(), g.arc_target.tolist()))
    assert nx.is_strongly_connected(G)
    m = csr_matrix((np.ones(len(src)), (src, g.arc_target)), shape=(n, n))
    assert connected_components(m, connection="strong")[0] == 1


def test_arcs_sorted_by_target(dataset):
    d, _ = dataset
    _, g, _, _ = load(d)
    n = g.node_count
    src = np.repeat(np.arange(n), np.diff(g.arc_offset.astype(np.int64)))
    same = src[1:] == src[:-1]
    assert np.all(np.diff(g.arc_target.astype(np.int64))[same] >= 0)


def test_segments_match_arcs(dataset):
    d, _ = dataset
    _, g, r, _ = load(d)
    src = np.repeat(np.arange(g.node_count), np.diff(g.arc_offset.astype(np.int64)))
    seg = (g.arc_seg & gf.SEG_ID_MASK).astype(np.int64)
    rev = (g.arc_seg & gf.SEG_DIR_BIT) != 0
    assert seg.max() < r.seg_count
    ps = r.seg_pt_start.astype(np.int64)
    pts = r.pts.reshape(-1, 2).astype(np.int64)
    first, last = pts[ps[seg]], pts[ps[seg + 1] - 1]
    nxy = np.column_stack([g.node_x, g.node_y]).astype(np.int64)
    a = np.where(rev[:, None], nxy[g.arc_target], nxy[src])  # where the stored geometry must start
    b = np.where(rev[:, None], nxy[src], nxy[g.arc_target])
    assert np.abs(first - a).max() <= 1 and np.abs(last - b).max() <= 1
    assert len(np.unique(seg)) == r.seg_count, "every segment is used by some arc"


def test_weights_and_snap(dataset):
    d, _ = dataset
    _, g, _, _ = load(d)
    assert g.arc_weight.min() >= 1 and int(g.arc_weight.max()) <= gf.GRID_MAX
    assert np.mean((g.node_flags & gf.NODE_FLAG_SNAP) != 0) >= 0.8
    assert np.all(((g.node_flags & 1) != 0) == ((g.node_flags & 2) != 0))


def test_morton_order(dataset):
    d, _ = dataset
    _, g, _, _ = load(d)
    mo = morton(g.node_x, g.node_y).astype(np.int64)
    assert np.all(np.diff(mo) >= 0)


def test_json_files_match_contract(dataset):
    d, _ = dataset
    m, g, r, j = load(d)
    assert set(m) == {"format", "buildId", "builtAt", "osmDataAt", "attribution", "licence", "bbox", "counts", "files"}
    assert m["format"] == 1 and m["licence"] == "ODbL-1.0" and "OpenStreetMap" in m["attribution"]
    assert set(m["bbox"]) == {"minX", "minY", "maxX", "maxY"}
    assert set(m["counts"]) == {"nodes", "arcs", "segs", "points", "venues", "places"}
    assert set(m["files"]) == {"graph", "roads", "basemap", "venues", "places"}
    bid = m["buildId"]
    assert g.build_id == bid and r.build_id == bid
    for k, v in m["files"].items():
        assert set(v) == {"path", "bytes", "sha256"}
        blob = (d / v["path"]).read_bytes()
        assert len(blob) == v["bytes"] and hashlib.sha256(blob).hexdigest() == v["sha256"]
        assert v["path"].split(".")[1] == v["sha256"][:8] and v["path"].startswith(k + ".")
    on_disk = {p.name for p in d.iterdir()}
    assert on_disk == {"manifest.json"} | {v["path"] for v in m["files"].values()}, "stale files left behind"
    assert all(SHA_NAME.match(n) for n in on_disk - {"manifest.json"})
    c = m["counts"]
    assert (c["nodes"], c["arcs"], c["segs"], c["points"]) == (g.node_count, g.arc_count, r.seg_count, r.point_count)

    bm = j["basemap"]
    assert set(bm) == {"format", "buildId", "land", "water", "park"} and bm["buildId"] == bid and bm["format"] == 1
    assert len(bm["land"]) > 0
    for key in ("land", "water", "park"):
        for poly in bm[key]:
            for ring in poly:
                assert len(ring) % 2 == 0 and len(ring) >= 6
                assert all(isinstance(q, int) and 0 <= q <= gf.GRID_MAX for q in ring)
    v = j["venues"]
    assert set(v) == {"format", "buildId", "name", "cat", "x", "y", "node", "walkSec", "osm"} and v["buildId"] == bid
    n = len(v["name"])
    assert n == c["venues"] and all(len(v[q]) == n for q in ("cat", "x", "y", "node", "walkSec", "osm"))
    assert all(0 <= q <= 3 for q in v["cat"]) and all(1 <= w <= 600 for w in v["walkSec"])
    assert all(re.fullmatch(r"[nwr]\d+", o) for o in v["osm"])
    p = j["places"]
    assert set(p) == {"format", "buildId", "name", "kind", "x", "y"} and p["buildId"] == bid
    k = len(p["name"])
    assert k == c["places"] and all(len(p[q]) == k for q in ("kind", "x", "y")) and all(0 <= q <= 3 for q in p["kind"])


def test_venue_nodes_are_snap(dataset):
    d, _ = dataset
    _, g, _, j = load(d)
    nodes = np.array(j["venues"]["node"], dtype=np.int64)
    assert len(nodes) == 0 or (nodes.max() < g.node_count and np.all(g.node_flags[nodes] & gf.NODE_FLAG_SNAP))


def test_required_places(dataset):
    d, bbox = dataset
    _, _, _, j = load(d)
    assert missing_required(j["places"], bbox) == []


def test_all_venue_kinds_on_full_island(dataset):
    d, bbox = dataset
    if bbox is not None:
        pytest.skip("small area")
    _, _, _, j = load(d)
    assert set(j["venues"]["cat"]) == {0, 1, 2, 3}


def test_deterministic(bishan_dirs):
    a, b = bishan_dirs
    fa = sorted(p.name for p in a.iterdir())
    assert fa == sorted(p.name for p in b.iterdir())
    for n in fa:
        assert (a / n).read_bytes() == (b / n).read_bytes(), n
