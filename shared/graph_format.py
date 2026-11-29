"""Lepak binary data contract (format version 1), Python twin of shared/graph-format.ts.

SINGLE SOURCE OF TRUTH together with the TS file: byte layouts are documented
there. Any change must be mirrored in both files, bump FORMAT_VERSION, and be
approved by the lead. Specialists import this module; they do not edit it.

Used by: pipeline (writer), engine/reference (reader + synthetic writer).
Depends only on numpy and the standard library.
"""
from __future__ import annotations

import gzip
import struct
from dataclasses import dataclass
from pathlib import Path

import numpy as np

FORMAT_VERSION = 1

# ------------------------------------------------------------------ projection
LON0 = 103.55
LAT0 = 1.5
M_PER_DEG_LON = 111290.0
M_PER_DEG_LAT = 110574.0
GRID_MAX = 65535  # coordinates must fit u16


def lonlat_to_xy(lon, lat):
    """Degrees -> grid metres (float). Works on scalars and numpy arrays."""
    return (np.asarray(lon) - LON0) * M_PER_DEG_LON, (LAT0 - np.asarray(lat)) * M_PER_DEG_LAT


def xy_to_lonlat(x, y):
    return LON0 + np.asarray(x) / M_PER_DEG_LON, LAT0 - np.asarray(y) / M_PER_DEG_LAT


# ------------------------------------------------------------------ constants
GRAPH_MAGIC = b"LPKG"
GRAPH_HEADER_BYTES = 64
WEIGHT_UNIT_MS = 100
NODE_FLAG_SNAP = 1
NODE_FLAG_MEET = 2
SEG_DIR_BIT = 0x80000000
SEG_ID_MASK = 0x7FFFFFFF

ROADS_MAGIC = b"LPKR"
ROADS_HEADER_BYTES = 32
ROAD_CLASS = {"MOTORWAY": 0, "TRUNK": 1, "PRIMARY": 2, "SECONDARY": 3, "TERTIARY": 4, "MINOR": 5, "LINK": 6}

_GRAPH_HEADER = struct.Struct("<4sHHIIIIII4d")  # 64 bytes
_ROADS_HEADER = struct.Struct("<4sHHIII12x")  # 32 bytes
assert _GRAPH_HEADER.size == GRAPH_HEADER_BYTES and _ROADS_HEADER.size == ROADS_HEADER_BYTES


def _pad4(b: bytes) -> bytes:
    return b + b"\0" * (-len(b) % 4)


@dataclass
class Graph:
    build_id: int
    seg_count: int
    node_x: np.ndarray  # uint16[N]
    node_y: np.ndarray  # uint16[N]
    node_flags: np.ndarray  # uint8[N]
    arc_offset: np.ndarray  # uint32[N+1]
    arc_target: np.ndarray  # uint32[A]
    arc_weight: np.ndarray  # uint16[A]
    arc_seg: np.ndarray  # uint32[A]

    @property
    def node_count(self) -> int:
        return len(self.node_x)

    @property
    def arc_count(self) -> int:
        return len(self.arc_target)

    def validate(self) -> None:
        n, a = self.node_count, self.arc_count
        assert len(self.node_y) == n and len(self.node_flags) == n
        assert len(self.arc_offset) == n + 1 and self.arc_offset[0] == 0 and self.arc_offset[-1] == a
        assert np.all(np.diff(self.arc_offset.astype(np.int64)) >= 0)
        assert len(self.arc_weight) == a and len(self.arc_seg) == a
        assert a == 0 or (int(self.arc_target.max()) < n), "arc target out of range"
        assert a == 0 or int(self.arc_weight.min()) >= 1, "arc weight must be >= 1"
        assert a == 0 or int((self.arc_seg & SEG_ID_MASK).max()) < self.seg_count, "arc seg out of range"
        src = np.repeat(np.arange(n, dtype=np.uint32), np.diff(self.arc_offset.astype(np.int64)))
        assert not np.any(src == self.arc_target), "self-loop"


@dataclass
class Roads:
    build_id: int
    seg_class: np.ndarray  # uint8[S]
    seg_pt_start: np.ndarray  # uint32[S+1]
    pts: np.ndarray  # uint16[2P], interleaved x,y

    @property
    def seg_count(self) -> int:
        return len(self.seg_class)

    @property
    def point_count(self) -> int:
        return len(self.pts) // 2

    def validate(self) -> None:
        s = self.seg_count
        assert len(self.seg_pt_start) == s + 1 and self.seg_pt_start[0] == 0
        assert self.seg_pt_start[-1] == self.point_count
        assert np.all(np.diff(self.seg_pt_start.astype(np.int64)) >= 2), "every segment needs >= 2 points"


# ------------------------------------------------------------------ write
def graph_to_bytes(g: Graph) -> bytes:
    g.validate()
    head = _GRAPH_HEADER.pack(GRAPH_MAGIC, FORMAT_VERSION, 0, g.node_count, g.arc_count, g.seg_count,
                              WEIGHT_UNIT_MS, g.build_id, 0, LON0, LAT0, M_PER_DEG_LON, M_PER_DEG_LAT)
    body = b"".join([
        _pad4(g.node_x.astype("<u2").tobytes()),
        _pad4(g.node_y.astype("<u2").tobytes()),
        _pad4(g.node_flags.astype("u1").tobytes()),
        g.arc_offset.astype("<u4").tobytes(),
        g.arc_target.astype("<u4").tobytes(),
        _pad4(g.arc_weight.astype("<u2").tobytes()),
        g.arc_seg.astype("<u4").tobytes(),
    ])
    return head + body


def roads_to_bytes(r: Roads) -> bytes:
    r.validate()
    head = _ROADS_HEADER.pack(ROADS_MAGIC, FORMAT_VERSION, 0, r.seg_count, r.point_count, r.build_id)
    body = b"".join([
        _pad4(r.seg_class.astype("u1").tobytes()),
        r.seg_pt_start.astype("<u4").tobytes(),
        r.pts.astype("<u2").tobytes(),
    ])
    return head + body


def write_gz(path: str | Path, data: bytes) -> int:
    """Write gzip (level 9, mtime 0 so output is reproducible). Returns compressed size."""
    blob = gzip.compress(data, compresslevel=9, mtime=0)
    Path(path).write_bytes(blob)
    return len(blob)


# ------------------------------------------------------------------ read
def _read_maybe_gz(path: str | Path) -> bytes:
    raw = Path(path).read_bytes()
    return gzip.decompress(raw) if raw[:2] == b"\x1f\x8b" else raw


def graph_from_bytes(buf: bytes) -> Graph:
    magic, ver, _flags, n, a, s, unit, build_id, _r, lon0, lat0, mx, my = _GRAPH_HEADER.unpack_from(buf, 0)
    assert magic == GRAPH_MAGIC, "bad magic"
    assert ver == FORMAT_VERSION and unit == WEIGHT_UNIT_MS
    assert (lon0, lat0, mx, my) == (LON0, LAT0, M_PER_DEG_LON, M_PER_DEG_LAT), "projection mismatch"
    o = GRAPH_HEADER_BYTES

    def take(dtype, count, pad=True):
        nonlocal o
        arr = np.frombuffer(buf, dtype=dtype, count=count, offset=o)
        o += arr.nbytes
        if pad:
            o += -o % 4
        return arr

    g = Graph(build_id, s, take("<u2", n), take("<u2", n), take("u1", n), take("<u4", n + 1),
              take("<u4", a), take("<u2", a), take("<u4", a))
    assert o == len(buf), f"size {len(buf)}, expected {o}"
    g.validate()
    return g


def roads_from_bytes(buf: bytes) -> Roads:
    magic, ver, _flags, s, p, build_id = _ROADS_HEADER.unpack_from(buf, 0)
    assert magic == ROADS_MAGIC and ver == FORMAT_VERSION
    o = ROADS_HEADER_BYTES
    seg_class = np.frombuffer(buf, "u1", s, o); o += s + (-s % 4)
    seg_pt_start = np.frombuffer(buf, "<u4", s + 1, o); o += 4 * (s + 1)
    pts = np.frombuffer(buf, "<u2", 2 * p, o); o += 4 * p
    assert o == len(buf), f"size {len(buf)}, expected {o}"
    r = Roads(build_id, seg_class, seg_pt_start, pts)
    r.validate()
    return r


def read_graph(path: str | Path) -> Graph:
    return graph_from_bytes(_read_maybe_gz(path))


def read_roads(path: str | Path) -> Roads:
    return roads_from_bytes(_read_maybe_gz(path))
