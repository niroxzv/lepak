"""venues.json and places.json rows from OSM features."""
from __future__ import annotations

import math
import re

import numpy as np
from scipy.spatial import cKDTree
from shapely import prepared
from shapely.geometry import Point

from . import config
from .shapes import to_xy
from shared import graph_format as gf

VENUE_CATEGORIES = ["mall", "hawker", "food_court", "cafe"]
PLACE_KINDS = ["town", "suburb", "quarter", "neighbourhood"]
_HAWKER = re.compile(config.HAWKER_RE)


def _s(row, col):
    v = row.get(col)
    return v if isinstance(v, str) else ""


def venue_category(row):
    name = _s(row, "name").strip()
    if not name:
        return None
    amen, shop = _s(row, "amenity"), _s(row, "shop")
    if shop == "mall":
        return 0
    if amen in ("food_court", "marketplace"):
        if _HAWKER.search(name):
            return 1
        return 2 if amen == "food_court" else None
    if amen == "cafe":
        return 3
    return None


def _centroid_xy(geom):
    g = to_xy(geom)
    c = g.centroid if g.geom_type != "Point" else g
    return c.x, c.y


def build_venues(gdf, node_x, node_y, node_flags, jurong, build_id):
    rows = []
    for _, r in gdf.iterrows():
        cat = venue_category(r)
        if cat is None or r.geometry is None or r.geometry.is_empty:
            continue
        x, y = _centroid_xy(r.geometry)
        rows.append((cat, _s(r, "name").strip(), x, y, r["osm"]))
    st = {"candidates": len(rows)}
    if jurong is not None:
        pj = prepared.prep(jurong)
        rows = [r for r in rows if not pj.contains(Point(r[2], r[3]))]
    rows.sort(key=lambda r: (r[0], r[1].lower(), r[4]))
    kept, by_name = [], {}
    for r in rows:  # best category first, so a duplicate keeps the higher category
        key = r[1].lower()
        if any(math.hypot(r[2] - o[2], r[3] - o[3]) <= config.VENUE_DEDUPE_M for o in by_name.get(key, [])):
            continue
        by_name.setdefault(key, []).append(r)
        kept.append(r)
    st["after_dedupe"] = len(kept)
    snap_ids = np.flatnonzero(node_flags & gf.NODE_FLAG_SNAP)
    tree = cKDTree(np.column_stack([node_x[snap_ids], node_y[snap_ids]]).astype(float))
    out = []
    for cat, name, x, y, osm in kept:
        d, i = tree.query([x, y])
        walk = math.ceil(d / config.WALK_SPEED_MS)
        if walk > config.MAX_WALK_S:
            continue
        xi, yi = int(round(x)), int(round(y))
        if not (0 <= xi <= gf.GRID_MAX and 0 <= yi <= gf.GRID_MAX):
            continue
        out.append((cat, name, xi, yi, int(snap_ids[i]), int(walk), osm))
    st["dropped_walk_over_600s"] = len(kept) - len(out)
    out.sort(key=lambda r: (r[2], r[3], r[0], r[1], r[6]))
    st["by_category"] = {c: sum(1 for r in out if r[0] == i) for i, c in enumerate(VENUE_CATEGORIES)}
    f = {"format": 1, "buildId": build_id,
         "name": [r[1] for r in out], "cat": [r[0] for r in out], "x": [r[2] for r in out],
         "y": [r[3] for r in out], "node": [r[4] for r in out], "walkSec": [r[5] for r in out],
         "osm": [r[6] for r in out]}
    return f, st


def build_places(gdf, land, build_id):
    pl = prepared.prep(land)
    rows = []
    for _, r in gdf.iterrows():
        name, kind = _s(r, "name").strip(), _s(r, "place")
        if not name or kind not in PLACE_KINDS or r.geometry is None or r.geometry.is_empty:
            continue
        g = to_xy(r.geometry)
        p = g if g.geom_type == "Point" else g.representative_point()
        if not pl.contains(p):
            continue
        rows.append((PLACE_KINDS.index(kind), name, int(round(p.x)), int(round(p.y)), r["osm"]))
    rows.sort(key=lambda r: (r[0], r[1].lower(), r[4]))
    kept, by_name = [], {}
    for r in rows:  # coarse kind first; same name within 500 m is a duplicate
        key = r[1].lower()
        if any(math.hypot(r[2] - o[2], r[3] - o[3]) <= 500 for o in by_name.get(key, [])):
            continue
        by_name.setdefault(key, []).append(r)
        kept.append(r)
    kept.sort(key=lambda r: (r[2], r[3], r[0], r[1]))
    return {"format": 1, "buildId": build_id, "name": [r[1] for r in kept], "kind": [r[0] for r in kept],
            "x": [r[2] for r in kept], "y": [r[3] for r in kept]}
