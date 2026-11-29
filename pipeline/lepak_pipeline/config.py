"""Constants for the pipeline, exactly as in ARCHITECTURE section 2."""
from __future__ import annotations

from pathlib import Path

from . import REPO_ROOT

DATA_RAW = REPO_ROOT / "data" / "raw"
OSMNX_CACHE = DATA_RAW / "osmnx-cache"
DEFAULT_OUT = REPO_ROOT / "web" / "public" / "data"
STATS_DIR = REPO_ROOT / "pipeline" / "out"

PLACE_NAME = "Singapore"
BISHAN_LATLON = (1.3508, 103.8485)
DEV_BBOX = (103.83, 1.33, 103.87, 1.36)  # minLon, minLat, maxLon, maxLat

# Effective speeds, km/h (first value of the highway tag when it is a list).
SPEED_KMH = {
    "motorway": 70, "motorway_link": 40,
    "trunk": 50, "trunk_link": 35,
    "primary": 40, "primary_link": 30,
    "secondary": 35, "secondary_link": 28,
    "tertiary": 30, "tertiary_link": 25,
    "unclassified": 25, "residential": 22,
    "living_street": 10,
}
SPEED_OTHER_KMH = 20

SIGNAL_PENALTY_S = 12.0
JUNCTION_PENALTY_S = 3.0
JUNCTION_MIN_NEIGHBOURS = 3
NO_PENALTY_CLASSES = {"motorway", "motorway_link"}

# Nodes whose incident arcs are all of these classes are not SNAP/MEET.
NO_SNAP_CLASSES = {"motorway", "motorway_link", "trunk_link"}
MIN_SNAP_FRACTION = 0.80

DP_TOLERANCE_M = 3.0
MAX_WEIGHT_DS = 65535

# basemap
LAND_SIMPLIFY_M, LAND_MIN_AREA_M2 = 5.0, 2000.0
WATER_SIMPLIFY_M, WATER_MIN_AREA_M2 = 5.0, 5000.0
PARK_SIMPLIFY_M, PARK_MIN_AREA_M2 = 8.0, 10000.0

# venues
VENUE_DEDUPE_M = 50.0
WALK_SPEED_MS = 1.25  # 4.5 km/h
MAX_WALK_S = 600
HAWKER_RE = r"(?i)hawker|food cent(?:re|er)|market"

# places
PLACE_REQUIRED = {  # name -> (lat, lon), used only to decide whether a run's bbox should contain it
    "Bishan": (1.3508, 103.8485), "Tampines": (1.3496, 103.9568), "Jurong East": (1.3331, 103.7436),
    "Woodlands": (1.4370, 103.7865), "Punggol": (1.4051, 103.9024), "Queenstown": (1.2942, 103.7861),
    "Toa Payoh": (1.3343, 103.8563),
}

ATTRIBUTION = "© OpenStreetMap contributors"
LICENCE = "ODbL-1.0"
