"""Road graph: weights, simplify, SCC, flags, segments, renumber, integer weights (ARCHITECTURE section 2)."""
from __future__ import annotations

import math

import networkx as nx
import numpy as np
import osmnx as ox
from shapely import prepared
from shapely.geometry import LineString, Point

from . import config
from shared import graph_format as gf


def first(v):
    return v[0] if isinstance(v, (list, tuple)) else v


def _has_signal(v) -> bool:
    if isinstance(v, (list, tuple)):
        return "traffic_signals" in v
    return v == "traffic_signals"


def add_weights(G: nx.MultiDiGraph) -> None:
    """Arc time (s) = length / speed(class) + penalty at the head node. Stored as travel_time."""
    pen = {}
    for n in G.nodes:
        if _has_signal(G.nodes[n].get("highway")):
            pen[n] = config.SIGNAL_PENALTY_S
        else:
            nb = (set(G.pred[n]) | set(G.succ[n])) - {n}
            pen[n] = config.JUNCTION_PENALTY_S if len(nb) >= config.JUNCTION_MIN_NEIGHBOURS else 0.0
    for u, v, k, d in G.edges(keys=True, data=True):
        cls = first(d.get("highway"))
        speed = config.SPEED_KMH.get(cls, config.SPEED_OTHER_KMH) / 3.6
        t = d["length"] / speed
        if cls not in config.NO_PENALTY_CLASSES:
            t += pen[v]
        d["travel_time"] = t


def road_class(cls) -> int:
    rc = gf.ROAD_CLASS
    if cls and cls.endswith("_link"):
        return rc["LINK"]
    return {"motorway": rc["MOTORWAY"], "trunk": rc["TRUNK"], "primary": rc["PRIMARY"],
            "secondary": rc["SECONDARY"], "tertiary": rc["TERTIARY"]}.get(cls, rc["MINOR"])


def _spread(v: np.ndarray) -> np.ndarray:
    v = v.astype(np.uint64) & np.uint64(0xFFFF)
    v = (v | (v << np.uint64(8))) & np.uint64(0x00FF00FF)
    v = (v | (v << np.uint64(4))) & np.uint64(0x0F0F0F0F)
    v = (v | (v << np.uint64(2))) & np.uint64(0x33333333)
    v = (v | (v << np.uint64(1))) & np.uint64(0x55555555)
    return v


def morton(x: np.ndarray, y: np.ndarray) -> np.ndarray:
    return _spread(x) | (_spread(y) << np.uint64(1))


def build_graph(G_raw: nx.MultiDiGraph, build_id: int, jurong=None):
    """Returns (Graph, Roads, stats). jurong is a shapely geometry in grid metres or None."""
    st = {}
    G = G_raw.copy()
    st["raw_nodes"], st["raw_arcs"] = G.number_of_nodes(), G.number_of_edges()

    bad = []
    for n, d in G.nodes(data=True):
        x, y = gf.lonlat_to_xy(d["x"], d["y"])
        if not (0 <= x <= gf.GRID_MAX and 0 <= y <= gf.GRID_MAX):
            bad.append(n)
    G.remove_nodes_from(bad)
    st["off_grid_nodes_removed"] = len(bad)

    add_weights(G)
    G = ox.simplify_graph(G, edge_attr_aggs={"length": sum, "travel_time": sum})
    st["simplified_nodes"], st["simplified_arcs"] = G.number_of_nodes(), G.number_of_edges()
    G.remove_edges_from([(u, v, k) for u, v, k in list(G.edges(keys=True)) if u == v])
    G.remove_nodes_from(list(nx.isolates(G)))

    n_before = G.number_of_nodes()
    G = ox.truncate.largest_component(G, strongly=True)
    st["scc_dropped_nodes"] = n_before - G.number_of_nodes()
    assert nx.is_strongly_connected(G)

    osm_ids = sorted(G.nodes)
    nidx = {n: i for i, n in enumerate(osm_ids)}
    lon = np.array([G.nodes[n]["x"] for n in osm_ids])
    lat = np.array([G.nodes[n]["y"] for n in osm_ids])
    fx, fy = gf.lonlat_to_xy(lon, lat)
    nx_ = np.rint(fx).astype(np.int64)
    ny_ = np.rint(fy).astype(np.int64)

    arcs = []  # (u, v, time_s, cls_name, seg_key, flipped)
    segs = {}  # key -> [cls, pts]
    for u, v, k, d in sorted(G.edges(keys=True, data=True), key=lambda e: (e[0], e[1], e[2])):
        iu, iv = nidx[u], nidx[v]
        cls_name = first(d.get("highway"))
        if "geometry" in d:
            xs, ys = d["geometry"].xy
            gx, gy = gf.lonlat_to_xy(np.array(xs), np.array(ys))
            pts = np.column_stack([gx, gy])
        else:
            pts = np.array([[fx[iu], fy[iu]], [fx[iv], fy[iv]]])
        flipped = iu > iv  # stored geometry runs from the lower provisional id to the higher
        if flipped:
            pts = pts[::-1]
        a, b = (iv, iu) if flipped else (iu, iv)
        ls = LineString(pts).simplify(config.DP_TOLERANCE_M, preserve_topology=False)
        q = np.rint(np.asarray(ls.coords)).astype(np.int64)
        q[0] = (nx_[a], ny_[a])
        q[-1] = (nx_[b], ny_[b])
        q = np.clip(q, 0, gf.GRID_MAX)
        keep = np.ones(len(q), bool)
        keep[1:] = np.any(q[1:] != q[:-1], axis=1)
        keep[-1] = True
        q = q[keep]
        if len(q) < 2:
            q = np.array([[nx_[a], ny_[a]], [nx_[b], ny_[b]]])
        key = (a, b, q.tobytes())
        if key not in segs:
            segs[key] = [road_class(cls_name), q]
        arcs.append((iu, iv, d["travel_time"], cls_name, key, flipped))
    st["simplified_arcs_final"] = len(arcs)

    n = len(osm_ids)
    normal = np.zeros(n, bool)
    for iu, iv, _t, cn, _k, _f in arcs:
        if cn not in config.NO_SNAP_CLASSES:
            normal[iu] = normal[iv] = True
    snap = normal.copy()
    st["nodes_motorway_only"] = int((~normal).sum())
    if jurong is not None:
        pj = prepared.prep(jurong)
        inj = np.array([pj.contains(Point(x, y)) for x, y in zip(nx_, ny_)])
        snap &= ~inj
        st["nodes_in_jurong_island"] = int(inj.sum())
    flags = np.where(snap, gf.NODE_FLAG_SNAP | gf.NODE_FLAG_MEET, 0).astype(np.uint8)
    st["snap_fraction"] = round(float(snap.mean()), 4)
    assert snap.mean() >= config.MIN_SNAP_FRACTION, f"SNAP fraction {snap.mean():.3f} below 0.8"

    order = np.lexsort((np.arange(n), morton(nx_, ny_)))  # ties: provisional (osm id) order
    new_of_old = np.empty(n, np.int64)
    new_of_old[order] = np.arange(n)
    nxs, nys, nfl = nx_[order].astype(np.uint16), ny_[order].astype(np.uint16), flags[order]

    keys = list(segs.keys())
    first_pts = np.array([segs[k][1][0] for k in keys])
    mort = morton(first_pts[:, 0], first_pts[:, 1])
    seg_order = sorted(range(len(keys)), key=lambda i: (int(mort[i]), keys[i][0], keys[i][1], keys[i][2]))
    seg_id = {keys[i]: j for j, i in enumerate(seg_order)}
    S = len(keys)
    seg_class = np.array([segs[keys[i]][0] for i in seg_order], np.uint8)
    seg_len = np.array([len(segs[keys[i]][1]) for i in seg_order], np.int64)
    seg_pt_start = np.zeros(S + 1, np.int64)
    np.cumsum(seg_len, out=seg_pt_start[1:])
    pts = np.concatenate([segs[keys[i]][1] for i in seg_order]).astype(np.uint16).reshape(-1)

    A = len(arcs)
    src = new_of_old[np.array([a[0] for a in arcs])]
    tgt = new_of_old[np.array([a[1] for a in arcs])]
    ds = np.array([max(1, math.ceil(round(a[2] * 10, 6))) for a in arcs], np.int64)
    st["max_weight_ds"] = int(ds.max())
    assert ds.max() <= config.MAX_WEIGHT_DS, f"weight overflow {ds.max()}"
    sid = np.array([seg_id[a[4]] for a in arcs], np.int64)
    flip = np.array([a[5] for a in arcs], bool)
    sarr = sid | np.where(flip, gf.SEG_DIR_BIT, 0).astype(np.int64)
    o = np.lexsort((sarr, ds, tgt, src))
    src, tgt, ds, sarr = src[o], tgt[o], ds[o], sarr[o]
    offs = np.zeros(n + 1, np.int64)
    np.cumsum(np.bincount(src, minlength=n), out=offs[1:])

    g = gf.Graph(build_id, S, nxs, nys, nfl, offs.astype(np.uint32), tgt.astype(np.uint32),
                 ds.astype(np.uint16), sarr.astype(np.uint32))
    r = gf.Roads(build_id, seg_class, seg_pt_start.astype(np.uint32), pts)
    g.validate()
    r.validate()
    st.update(N=n, A=A, S=S, P=r.point_count)
    return g, r, st
