"""Hashed output files, manifest, and cleanup of older builds."""
from __future__ import annotations

import gzip
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

from . import config
from shared import graph_format as gf

PATTERNS = {"graph": ("graph", "bin.gz"), "roads": ("roads", "bin.gz"), "basemap": ("basemap", "json"),
            "venues": ("venues", "json"), "places": ("places", "json")}


def dumps(obj) -> bytes:
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def iso(ts: int) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def write_all(out: Path, build_id: int, graph: gf.Graph, roads: gf.Roads, basemap: dict, venues: dict,
              places: dict, land_bounds) -> dict:
    out.mkdir(parents=True, exist_ok=True)
    blobs = {
        "graph": gzip.compress(gf.graph_to_bytes(graph), compresslevel=9, mtime=0),
        "roads": gzip.compress(gf.roads_to_bytes(roads), compresslevel=9, mtime=0),
        "basemap": dumps(basemap), "venues": dumps(venues), "places": dumps(places),
    }
    files, keep = {}, set()
    for key, blob in blobs.items():
        sha = hashlib.sha256(blob).hexdigest()
        stem, ext = PATTERNS[key]
        name = f"{stem}.{sha[:8]}.{ext}"
        (out / name).write_bytes(blob)
        keep.add(name)
        files[key] = {"path": name, "bytes": len(blob), "sha256": sha}
    for stem, ext in PATTERNS.values():
        for p in out.glob(f"{stem}.*.{ext}"):
            if p.name not in keep:
                p.unlink()
    x0, y0, x1, y1 = land_bounds
    manifest = {
        "format": 1, "buildId": build_id, "builtAt": iso(build_id), "osmDataAt": iso(build_id),
        "attribution": config.ATTRIBUTION, "licence": config.LICENCE,
        "bbox": {"minX": x0, "minY": y0, "maxX": x1, "maxY": y1},
        "counts": {"nodes": graph.node_count, "arcs": graph.arc_count, "segs": roads.seg_count,
                   "points": roads.point_count, "venues": len(venues["name"]), "places": len(places["name"])},
        "files": files,
    }
    (out / "manifest.json").write_bytes(dumps(manifest))
    return manifest
