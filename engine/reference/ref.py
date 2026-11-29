"""Brute-force networkx reference for the Lepak search engine (ARCHITECTURE section 3).

All weights are integers (deciseconds), so every result is exact and the TypeScript engine
must match it bit for bit. Nothing here is clever on purpose: one full Dijkstra per friend,
then plain loops over nodes and venues.

Library use:   g, venues = load(graph_path, venues_path); solve(g, venues, sources, ...)
Command line:  python ref.py --graph G --venues V --sources "12:0,40:0;7:0" --rule fair
"""
from __future__ import annotations

import argparse
import gzip
import json
import sys
from dataclasses import dataclass
from pathlib import Path

import networkx as nx
import numpy as np

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO))
from shared import graph_format as gf  # noqa: E402

VENUE_CATEGORIES = ["mall", "hawker", "food_court", "cafe"]
DEFAULT_VENUE_CATEGORIES = ["mall", "cafe"]
DEFAULT_SLACK_DS = 3000
SRC = "__source__"  # virtual super source (offsets become arc weights)


def bucket(ds: int) -> int:
    """Whole minutes, integer maths (never Python round)."""
    return (ds + 300) // 600


@dataclass
class Venues:
    name: list[str]
    cat: list[int]
    x: list[int]
    y: list[int]
    node: list[int]
    walk_ds: list[int]  # walkSec * 10

    def __len__(self) -> int:
        return len(self.name)


def read_json_maybe_gz(path) -> dict:
    raw = Path(path).read_bytes()
    if raw[:2] == b"\x1f\x8b":
        raw = gzip.decompress(raw)
    return json.loads(raw.decode("utf-8"))


def load_venues(path) -> Venues:
    j = read_json_maybe_gz(path)
    return Venues(j["name"], j["cat"], j["x"], j["y"], j["node"], [int(s) * 10 for s in j["walkSec"]])


def build_digraph(g: gf.Graph) -> nx.DiGraph:
    """nx.DiGraph with integer 'w'. Parallel arcs keep the cheapest."""
    d = nx.DiGraph()
    d.add_nodes_from(range(g.node_count))
    off = g.arc_offset
    for u in range(g.node_count):
        for a in range(int(off[u]), int(off[u + 1])):
            v, w = int(g.arc_target[a]), int(g.arc_weight[a])
            if d.has_edge(u, v):
                w = min(w, d[u][v]["w"])
            d.add_edge(u, v, w=w)
    return d


def load(graph_path, venues_path):
    g = gf.read_graph(graph_path)
    return g, load_venues(venues_path)


class Solver:
    """Holds the digraph so many cases can share it."""

    def __init__(self, g: gf.Graph, venues: Venues):
        self.g = g
        self.venues = venues
        self.d = build_digraph(g)
        self.flags = [int(f) for f in g.node_flags]
        self.meet_nodes = [u for u in range(g.node_count) if self.flags[u] & gf.NODE_FLAG_MEET]

    def friend_dist(self, seeds) -> dict[int, int]:
        """Distance field of one friend. seeds = [(node, offsetDs)]."""
        d = self.d
        d.add_node(SRC)
        for node, off in seeds:
            if d.has_edge(SRC, node):
                off = min(off, d[SRC][node]["w"])
            d.add_edge(SRC, node, w=int(off))
        try:
            dist = nx.single_source_dijkstra_path_length(d, SRC, weight="w")
        finally:
            d.remove_node(SRC)
        del dist[SRC]
        return dist

    def solve(self, sources, rule, slack=DEFAULT_SLACK_DS, cats=None):
        cats = DEFAULT_VENUE_CATEGORIES if cats is None else cats
        cat_ok = {VENUE_CATEGORIES.index(c) for c in cats}
        dists = [self.friend_dist(s) for s in sources]
        return self.solve_from(dists, rule, slack, cat_ok)

    def solve_from(self, dists, rule, slack, cat_ok):
        k = len(dists)
        n = self.g.node_count
        assert all(len(dd) == n for dd in dists), "graph must be strongly connected"
        mx = [max(dd[u] for dd in dists) for u in range(n)]
        sm = [sum(dd[u] for dd in dists) for u in range(n)]
        V = self.venues
        if rule == "fair":
            best = min(self.meet_nodes, key=lambda u: (mx[u], sm[u], u))
            t_star = mx[best]
            limit = t_star + slack
            cands = []
            for v in range(len(V)):
                if V.cat[v] not in cat_ok:
                    continue
                nd = V.node[v]
                if mx[nd] > limit:
                    continue
                vmax = mx[nd] + V.walk_ds[v]
                vsum = sm[nd] + k * V.walk_ds[v]
                cands.append(((bucket(vmax), V.cat[v], vsum, v), v, vmax, vsum))
        else:
            best = min(self.meet_nodes, key=lambda u: (sm[u], mx[u], u))
            cands = []
            for v in range(len(V)):
                if V.cat[v] not in cat_ok:
                    continue
                nd = V.node[v]
                vmax = mx[nd] + V.walk_ds[v]
                vsum = sm[nd] + k * V.walk_ds[v]
                cands.append(((bucket(vsum), V.cat[v], vmax, v), v, vmax, vsum))
        cands.sort()
        ranked = [{"id": v, "maxDs": vmax, "sumDs": vsum} for _k, v, vmax, vsum in cands[:4]]
        venue = ranked[0] if ranked else None
        spot = V.node[venue["id"]] if venue else best
        return {
            "meetNode": best,
            "meetMaxDs": mx[best],
            "meetSumDs": sm[best],
            "venue": venue,
            "alts": ranked[1:4],
            "spotNode": spot,
            "trips": [dd[spot] for dd in dists],
        }


def solve(g, venues, sources, rule, slack=DEFAULT_SLACK_DS, cats=None):
    return Solver(g, venues).solve(sources, rule, slack, cats)


def _parse_sources(text: str):
    # "12:0,13:50;7:0" -> [[(12,0),(13,50)],[(7,0)]]
    return [[tuple(int(p) for p in s.split(":")) for s in f.split(",")] for f in text.split(";")]


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--graph", required=True)
    ap.add_argument("--venues", required=True)
    ap.add_argument("--sources", required=True, help='"node:offsetDs,...;node:offsetDs;..." one group per friend')
    ap.add_argument("--rule", choices=["fair", "total"], default="fair")
    ap.add_argument("--slack", type=int, default=DEFAULT_SLACK_DS)
    ap.add_argument("--cats", default=",".join(DEFAULT_VENUE_CATEGORIES))
    a = ap.parse_args()
    g, v = load(a.graph, a.venues)
    cats = [c for c in a.cats.split(",") if c]
    print(json.dumps(solve(g, v, _parse_sources(a.sources), a.rule, a.slack, cats), indent=1))


if __name__ == "__main__":
    main()
