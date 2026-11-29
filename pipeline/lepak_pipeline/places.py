"""Place names live in venues.build_places; this module only holds the required-name check."""
from __future__ import annotations

from . import config
from shared import graph_format as gf


def required_names_for(bbox_lonlat):
    """Required place names whose reference point falls inside the run's bbox (all of them for the full island)."""
    if bbox_lonlat is None:
        return list(config.PLACE_REQUIRED)
    x0, y0, x1, y1 = bbox_lonlat
    return [n for n, (lat, lon) in config.PLACE_REQUIRED.items() if x0 <= lon <= x1 and y0 <= lat <= y1]


def missing_required(places: dict, bbox_lonlat):
    have = {n.lower() for n in places["name"]}
    return [n for n in required_names_for(bbox_lonlat) if n.lower() not in have]
