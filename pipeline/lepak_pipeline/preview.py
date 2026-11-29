"""PNG preview of a built data dir: land, water, park, roads by class, venue dots."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from matplotlib.collections import LineCollection
from matplotlib.patches import PathPatch
from matplotlib.path import Path as MPath

from . import config
from shared import graph_format as gf

STYLE = {0: ("#c0392b", 1.2), 1: ("#d35400", 1.0), 2: ("#b9770e", 0.8), 3: ("#555555", 0.5),
         4: ("#777777", 0.35), 5: ("#aaaaaa", 0.15), 6: ("#d98880", 0.3)}
VENUE_COLOUR = ["#1f77b4", "#2ca02c", "#9467bd", "#e377c2"]


def _patch(polys, **kw):
    verts, codes = [], []
    for rs in polys:
        for r in rs:
            a = np.array(r, float).reshape(-1, 2)
            verts += list(a) + [a[0]]
            codes += [MPath.MOVETO] + [MPath.LINETO] * (len(a) - 1) + [MPath.CLOSEPOLY]
    return PathPatch(MPath(verts, codes), **kw)


def render(data_dir: Path, out_png: Path):
    m = json.loads((data_dir / "manifest.json").read_text(encoding="utf-8"))
    f = m["files"]
    base = json.loads((data_dir / f["basemap"]["path"]).read_text(encoding="utf-8"))
    ven = json.loads((data_dir / f["venues"]["path"]).read_text(encoding="utf-8"))
    roads = gf.read_roads(data_dir / f["roads"]["path"])
    b = m["bbox"]
    w, h = b["maxX"] - b["minX"], b["maxY"] - b["minY"]
    fig, ax = plt.subplots(figsize=(18, 18 * h / w + 0.2), dpi=130)
    ax.set_facecolor("#cfe3f1")
    ax.add_patch(_patch(base["land"], fc="#f2efe9", ec="#999", lw=0.3))
    ax.add_patch(_patch(base["park"], fc="#cfe5c4", ec="none"))
    ax.add_patch(_patch(base["water"], fc="#9cc8e8", ec="none"))
    ps = roads.seg_pt_start
    pts = roads.pts.reshape(-1, 2).astype(float)
    for cls in range(6, -1, -1):
        idx = np.flatnonzero(roads.seg_class == cls)
        lines = [pts[ps[i]:ps[i + 1]] for i in idx]
        col, lw = STYLE[cls]
        ax.add_collection(LineCollection(lines, colors=col, linewidths=lw))
    vx, vy, vc = np.array(ven["x"]), np.array(ven["y"]), np.array(ven["cat"])
    for c in range(4):
        s = vc == c
        ax.scatter(vx[s], vy[s], s=3, c=VENUE_COLOUR[c], zorder=5, linewidths=0)
    pad = 0.02 * w
    ax.set_xlim(b["minX"] - pad, b["maxX"] + pad)
    ax.set_ylim(b["maxY"] + pad, b["minY"] - pad)  # y grows south
    ax.set_aspect("equal")
    ax.axis("off")
    out_png.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_png, bbox_inches="tight")
    plt.close(fig)


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default=str(config.DEFAULT_OUT))
    ap.add_argument("--out", default=str(config.STATS_DIR / "preview.png"))
    a = ap.parse_args(argv)
    render(Path(a.data), Path(a.out))
    print(a.out)


if __name__ == "__main__":
    main()
