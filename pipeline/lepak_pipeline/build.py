"""CLI: python -m lepak_pipeline.build [--bbox minLon,minLat,maxLon,maxLat] [--out DIR] [--cache DIR] [--skip-download]"""
from __future__ import annotations

import argparse
import gzip
import json
import time
from pathlib import Path

from shapely.geometry import box

from . import config
from .download import load
from .graph import build_graph
from .places import missing_required
from .shapes import build_basemap, jurong_island, rings, to_xy
from .venues import build_places, build_venues
from .write import dumps, write_all


def run(bbox=None, out=config.DEFAULT_OUT, cache=config.OSMNX_CACHE, skip_download=False, refresh=False) -> dict:
    t0 = time.time()
    raw = load(bbox, Path(cache), skip_download, refresh)
    build_id = raw.downloaded_at
    t_dl = time.time() - t0
    boundary_xy = to_xy(raw.boundary)
    jurong = jurong_island(raw.features["jurong"])

    land, water, park = build_basemap(raw, boundary_xy)
    basemap = {"format": 1, "buildId": build_id, "land": rings(land), "water": rings(water), "park": rings(park)}
    graph, roads, st = build_graph(raw.graph, build_id, jurong)
    venues, vst = build_venues(raw.features["venues"], graph.node_x, graph.node_y, graph.node_flags, jurong, build_id)
    places = build_places(raw.features["places"], land, build_id)
    miss = missing_required(places, bbox)
    manifest = write_all(Path(out), build_id, graph, roads, basemap, venues, places, tuple(int(v) for v in land.bounds))

    stats = {
        "mode": "full Singapore" if bbox is None else f"bbox {bbox}",
        "buildId": build_id,
        **{k: st[k] for k in ("N", "A", "S", "P")},
        "venues": vst, "places": len(places["name"]), "required_places_missing": miss,
        "graph_stats": {k: v for k, v in st.items() if k not in ("N", "A", "S", "P")},
        "jurong_island_found": jurong is not None,
        "land_polygons": len(basemap["land"]), "water_polygons": len(basemap["water"]), "park_polygons": len(basemap["park"]),
        "file_bytes_on_wire": {k: v["bytes"] for k, v in manifest["files"].items()},
        "basemap_json_gzip_bytes": len(gzip.compress(dumps(basemap), 9, mtime=0)),
        "venues_places_gzip_bytes": len(gzip.compress(dumps(venues), 9, mtime=0)) + len(gzip.compress(dumps(places), 9, mtime=0)),
        "venues_places_raw_bytes": manifest["files"]["venues"]["bytes"] + manifest["files"]["places"]["bytes"],
        "download_or_load_seconds": round(t_dl, 1),
        "build_seconds": round(time.time() - t0, 1),
        "out": str(out),
    }
    config.STATS_DIR.mkdir(parents=True, exist_ok=True)
    (config.STATS_DIR / "stats.json").write_text(json.dumps(stats, indent=2), encoding="utf-8")
    return stats


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--bbox", help="minLon,minLat,maxLon,maxLat (dev: small area)")
    ap.add_argument("--out", default=str(config.DEFAULT_OUT))
    ap.add_argument("--cache", default=str(config.OSMNX_CACHE))
    ap.add_argument("--skip-download", action="store_true", help="fail instead of downloading if no snapshot exists")
    ap.add_argument("--refresh", action="store_true", help="ignore the snapshot and download again")
    a = ap.parse_args(argv)
    bbox = tuple(float(v) for v in a.bbox.split(",")) if a.bbox else None
    stats = run(bbox, a.out, a.cache, a.skip_download, a.refresh)
    print(json.dumps(stats, indent=2))


if __name__ == "__main__":
    main()
