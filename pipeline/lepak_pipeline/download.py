"""osmnx downloads, cached twice: osmnx's own HTTP cache and a pickled snapshot of the
parsed result (data/raw/<tag>/snapshot.pkl). With a snapshot present nothing touches the network."""
from __future__ import annotations

import pickle
import time
from dataclasses import dataclass, field
from pathlib import Path

import geopandas as gpd
import networkx as nx
import osmnx as ox
import pandas as pd
from shapely.geometry import box

from . import config

KEEP_COLS = ["geometry", "name", "amenity", "shop", "place", "natural", "landuse", "leisure", "waterway"]

TAGS = {
    "coast": {"natural": "coastline"},
    "water": {"natural": "water", "landuse": "reservoir", "waterway": "riverbank"},
    "park": {"leisure": ["park", "nature_reserve", "golf_course"],
             "landuse": ["forest", "recreation_ground"], "natural": "wood"},
    "venues": {"shop": "mall", "amenity": ["food_court", "marketplace", "cafe"]},
    "places": {"place": ["town", "suburb", "quarter", "neighbourhood"]},
    "jurong": {"place": "island"},
}


@dataclass
class Raw:
    downloaded_at: int  # unix seconds; becomes buildId
    boundary: object  # shapely (Multi)Polygon, lon/lat
    graph: nx.MultiDiGraph  # unsimplified, lon/lat
    features: dict = field(default_factory=dict)  # name -> GeoDataFrame (lon/lat)


def tag_for(bbox) -> str:
    return "singapore" if bbox is None else "bbox_" + "_".join(f"{v:.4f}" for v in bbox)


PBF = config.DATA_RAW / "bbbike" / "Singapore.osm.pbf"  # BBBike extract; used instead of Overpass when present

# osmnx's "drive" filter (same lists as its Overpass query), applied locally to the .pbf
_DRIVE_EXCLUDE = set("abandoned bridleway bus_guideway construction corridor cycleway elevator escalator footway no "
                     "path pedestrian planned platform proposed raceway razed rest_area service services steps track".split())


def _is_drive(t) -> bool:
    """Like osmnx's Overpass filter, whose `!~` is an unanchored regex: a word anywhere in the value excludes,
    so multi-valued tags such as access=private;delivery are dropped too."""
    hw = t.get("highway")
    if hw is None or any(x in hw for x in _DRIVE_EXCLUDE):
        return False
    return ("yes" not in t.get("area", "") and "private" not in t.get("access", "")
            and "no" not in t.get("motor_vehicle", "") and "no" not in t.get("motorcar", ""))


def _is_feature(t) -> bool:
    for tags in TAGS.values():
        for k, v in tags.items():
            val = t.get(k)
            if val is not None and (v is True or val == v or (isinstance(v, list) and val in v)):
                return True
    return False


def _pbf_to_xml(pbf: Path, out: Path) -> tuple[Path, Path]:
    """Write two small .osm XML files from the .pbf: drivable roads, and map features (with the nodes/ways they use)."""
    import osmium
    out.mkdir(parents=True, exist_ok=True)
    roads, feats = out / "roads.osm", out / "features.osm"
    for path, keep, kinds in ((roads, _is_drive, ("way",)), (feats, _is_feature, ("node", "way", "relation"))):
        with osmium.BackReferenceWriter(str(path), ref_src=str(pbf), overwrite=True) as w:
            for o in osmium.FileProcessor(str(pbf)):
                kind = {"n": "node", "w": "way", "r": "relation"}.get(o.type_str())
                if kind in kinds and keep(o.tags):
                    w.add(o)
        print(f"[download] wrote {path.name} ({path.stat().st_size / 1e6:.1f} MB)", flush=True)
    return roads, feats


def _from_pbf(boundary, pbf: Path) -> tuple[nx.MultiDiGraph, dict]:
    roads, feats_xml = _pbf_to_xml(pbf, pbf.parent / "xml")
    G = ox.graph_from_xml(roads, simplify=False, retain_all=True)
    G = ox.truncate.truncate_graph_polygon(G, boundary)
    feats = {}
    for name, tags in TAGS.items():
        try:
            gdf = ox.features_from_xml(feats_xml, polygon=boundary, tags=tags).reset_index()
            gdf["osm"] = gdf["element"].str[0] + gdf["id"].astype(str)
            feats[name] = gdf[[c for c in KEEP_COLS if c in gdf.columns] + ["osm"]].copy()
        except ox._errors.InsufficientResponseError:
            feats[name] = gpd.GeoDataFrame({c: [] for c in KEEP_COLS}, geometry="geometry", crs="EPSG:4326")
    return G, feats


ENDPOINTS = ["https://overpass-api.de/api", "https://overpass.private.coffee/api", "https://overpass.kumi.systems/api"]


def _retry(fn, what, attempts=8):
    """The public Overpass servers are often at capacity: retry with backoff, rotating mirrors."""
    for i in range(attempts):
        ox.settings.overpass_url = ENDPOINTS[i % len(ENDPOINTS)]
        try:
            return fn()
        except ox._errors.InsufficientResponseError:
            raise
        except Exception as e:  # network, timeout, 429/504
            wait = min(240, 15 * 2 ** i)
            print(f"[download] {what} failed on {ox.settings.overpass_url} ({type(e).__name__}); retry in {wait}s", flush=True)
            time.sleep(wait)
    raise RuntimeError(f"Overpass unavailable for {what}")


def _features(poly, tags) -> gpd.GeoDataFrame:
    try:
        gdf = _retry(lambda: ox.features_from_polygon(poly, tags), f"features {list(tags)}")
    except ox._errors.InsufficientResponseError:
        return gpd.GeoDataFrame({c: [] for c in KEEP_COLS}, geometry="geometry", crs="EPSG:4326")
    gdf = gdf.reset_index()
    gdf["osm"] = gdf["element"].str[0] + gdf["id"].astype(str)  # element: node/way/relation
    cols = [c for c in KEEP_COLS if c in gdf.columns] + ["osm"]
    return gdf[cols].copy()


def _slim_graph(G: nx.MultiDiGraph) -> nx.MultiDiGraph:
    H = nx.MultiDiGraph()
    H.graph["crs"] = G.graph.get("crs")
    for n, d in G.nodes(data=True):
        H.add_node(n, x=d["x"], y=d["y"], highway=d.get("highway"))
    for u, v, k, d in G.edges(keys=True, data=True):
        e = {"highway": d.get("highway"), "length": d["length"]}
        if "geometry" in d:
            e["geometry"] = d["geometry"]
        H.add_edge(u, v, k, **e)
    return H


def download(bbox, cache: Path) -> Raw:
    ox.settings.use_cache = True
    ox.settings.cache_folder = str(cache)
    ox.settings.log_console = True
    ox.settings.overpass_rate_limit = False
    ox.settings.requests_timeout = 240
    if bbox is None:
        boundary = ox.geocode_to_gdf(config.PLACE_NAME).geometry.iloc[0]
    else:
        boundary = box(*bbox)
    t0 = time.time()
    print(f"[download] graph ({'full Singapore' if bbox is None else bbox})", flush=True)
    if PBF.exists():
        print(f"[download] reading local {PBF}", flush=True)
        G, feats = _from_pbf(boundary, PBF)
    else:
        G = _retry(lambda: ox.graph_from_polygon(boundary, network_type="drive", simplify=False, retain_all=True), "graph")
        feats = {name: _features(boundary, tags) for name, tags in TAGS.items()}
    G = _slim_graph(G)
    print(f"[download] graph {G.number_of_nodes()} nodes {G.number_of_edges()} edges ({time.time() - t0:.0f}s)", flush=True)
    for name in TAGS:
        print(f"[download] {name}: {len(feats[name])} features", flush=True)
    return Raw(int(time.time()), boundary, G, feats)


def load(bbox, cache: Path, skip_download: bool = False, refresh: bool = False) -> Raw:
    snap = config.DATA_RAW / tag_for(bbox) / "snapshot.pkl"
    if snap.exists() and not refresh:
        print(f"[download] using snapshot {snap}", flush=True)
        with open(snap, "rb") as f:
            return pickle.load(f)
    if skip_download:
        raise SystemExit(f"--skip-download but no snapshot at {snap}")
    raw = download(bbox, cache)
    snap.parent.mkdir(parents=True, exist_ok=True)
    with open(snap, "wb") as f:
        pickle.dump(raw, f, protocol=5)
    return raw
