"""Map shapes (land, water, park) as integer grid rings; Jurong Island polygon."""
from __future__ import annotations

import numpy as np
import shapely
from shapely.geometry import LineString, MultiPolygon, Point, Polygon, box
from shapely.ops import linemerge, unary_union
from shapely.validation import make_valid

from . import config
from shared import graph_format as gf


def to_xy(geom):
    """Lon/lat shapely geometry -> grid metres (float)."""
    def f(c):
        x, y = gf.lonlat_to_xy(c[:, 0], c[:, 1])
        return np.column_stack([x, y])
    return shapely.transform(geom, f)


def polys_only(geom):
    """Keep only polygonal parts of any geometry."""
    if geom is None or geom.is_empty:
        return []
    if geom.geom_type == "Polygon":
        return [geom]
    if geom.geom_type in ("MultiPolygon", "GeometryCollection"):
        return [p for g in geom.geoms for p in polys_only(g)]
    return []


def _clean(geom):
    geom = make_valid(geom) if not geom.is_valid else geom
    return unary_union(polys_only(geom))


def _filter_area(geom, min_area):
    return unary_union([p for p in polys_only(geom) if p.area >= min_area])


def feature_polys(gdf, min_area):
    out = []
    for g in gdf.geometry:
        if g is None or g.is_empty or g.geom_type not in ("Polygon", "MultiPolygon"):
            continue
        for p in polys_only(_clean(to_xy(g))):
            if p.area >= min_area:
                out.append(p)
    return out


def build_land(coast_gdf, boundary_xy, max_gap_m=2000):
    """Land = islands traced by the coastline. OSM coastline ways are merged into rings; a ring that does not
    quite close (gaps in the source data, e.g. 811 m at Changi in the 2026-11 extract) is closed straight
    across when its ends are within max_gap_m. Closed coastline ways arrive from osmnx as Polygons."""
    lines = []
    for g in coast_gdf.geometry:
        if g is None or g.is_empty:
            continue
        g = to_xy(g)
        for part in (g.geoms if hasattr(g, "geoms") else [g]):
            if part.geom_type == "Polygon":
                lines.append(LineString(part.exterior.coords))
            elif part.geom_type == "LineString":
                lines.append(part)
    if not lines:
        return boundary_xy
    merged = linemerge(lines)
    islands = []
    for ln in (merged.geoms if hasattr(merged, "geoms") else [merged]):
        a, b = Point(ln.coords[0]), Point(ln.coords[-1])
        gap = a.distance(b)
        # close a gap only if it is short, or short next to the coastline it ends (a broken island ring)
        if len(ln.coords) < 4 or (not ln.is_closed and gap > max_gap_m and gap > 0.35 * ln.length):
            continue
        ring = Polygon(ln.coords)
        # OSM coastline keeps land on the left. Grid y points south, so a land ring is clockwise here.
        if ring.exterior.is_ccw:
            print(f"[land] skipped a coastline ring that encloses sea ({ring.area / 1e6:.1f} km2)", flush=True)
            continue
        if not ln.is_closed:
            print(f"[land] closed a {gap:.0f} m coastline gap ({ring.area / 1e6:.1f} km2)", flush=True)
        poly = ring.buffer(0)
        if not poly.is_empty:
            islands.append(poly)
    return unary_union(islands).intersection(boundary_xy)


def finish(geom, simplify, min_area, clip=None):
    if clip is not None:
        geom = geom.intersection(clip)
    geom = unary_union(polys_only(geom))
    geom = geom.simplify(simplify, preserve_topology=True)
    return _filter_area(geom, min_area)


def rings(geom):
    """Shapely polygonal geometry -> [[ring, ...], ...] of flat integer lists (not closed)."""
    out = []
    parts = sorted(polys_only(geom), key=lambda p: (round(p.bounds[0]), round(p.bounds[1]), -p.area))

    def ring(coords):
        q = np.clip(np.rint(np.asarray(coords)[:-1]), 0, gf.GRID_MAX).astype(np.int64)
        keep = np.ones(len(q), bool)
        keep[1:] = np.any(q[1:] != q[:-1], axis=1)
        q = q[keep]
        if len(q) > 1 and (q[0] == q[-1]).all():
            q = q[:-1]
        return q.reshape(-1).tolist() if len(q) >= 3 else None

    for p in parts:
        ext = ring(p.exterior.coords)
        if ext is None:
            continue
        rs = [ext] + [r for r in (ring(i.coords) for i in p.interiors) if r is not None]
        out.append(rs)
    return out


def jurong_island(jurong_gdf):
    """Jurong Island polygon in grid metres, or None if OSM did not return it."""
    polys = []
    for _, row in jurong_gdf.iterrows():
        if str(row.get("name", "")).strip().lower() == "jurong island":
            polys += polys_only(_clean(to_xy(row.geometry)))
    return unary_union(polys) if polys else None


def build_basemap(raw, boundary_xy):
    f = raw.features
    land_u = build_land(f["coast"], boundary_xy)
    land = finish(land_u, config.LAND_SIMPLIFY_M, config.LAND_MIN_AREA_M2)
    water = finish(unary_union(feature_polys(f["water"], config.WATER_MIN_AREA_M2)),
                   config.WATER_SIMPLIFY_M, config.WATER_MIN_AREA_M2, clip=land)
    park = finish(unary_union(feature_polys(f["park"], config.PARK_MIN_AREA_M2)),
                  config.PARK_SIMPLIFY_M, config.PARK_MIN_AREA_M2, clip=land)
    return land, water, park
