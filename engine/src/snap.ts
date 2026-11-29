import type { Graph } from "../../shared/graph-format.ts";
import { NODE_FLAG } from "../../shared/graph-format.ts";
import type { SnapHit } from "../../shared/protocol.ts";

export const SNAP_CELL_M = 200;

/** Uniform grid over SNAP nodes (CSR layout: cellStart / cellNodes). */
export interface SnapIndex {
  cols: number;
  rows: number;
  cellStart: Uint32Array; // cols*rows + 1
  cellNodes: Uint32Array; // node ids, ascending inside each cell
}

export function buildSnapIndex(g: Graph): SnapIndex {
  let maxX = 0, maxY = 0;
  for (let u = 0; u < g.nodeCount; u++) {
    if (g.nodeX[u] > maxX) maxX = g.nodeX[u];
    if (g.nodeY[u] > maxY) maxY = g.nodeY[u];
  }
  const cols = Math.floor(maxX / SNAP_CELL_M) + 1;
  const rows = Math.floor(maxY / SNAP_CELL_M) + 1;
  const cellStart = new Uint32Array(cols * rows + 1);
  const cellOf = (u: number) => Math.floor(g.nodeY[u] / SNAP_CELL_M) * cols + Math.floor(g.nodeX[u] / SNAP_CELL_M);
  let count = 0;
  for (let u = 0; u < g.nodeCount; u++) {
    if (g.nodeFlags[u] & NODE_FLAG.SNAP) {
      cellStart[cellOf(u) + 1]++;
      count++;
    }
  }
  for (let c = 0; c < cols * rows; c++) cellStart[c + 1] += cellStart[c];
  const fill = cellStart.slice(0, cols * rows);
  const cellNodes = new Uint32Array(count);
  for (let u = 0; u < g.nodeCount; u++) {
    if (g.nodeFlags[u] & NODE_FLAG.SNAP) cellNodes[fill[cellOf(u)]++] = u;
  }
  return { cols, rows, cellStart, cellNodes };
}

/**
 * Nearest SNAP node to (x, y) in grid metres, searched ring by ring out to maxDistM.
 * Nearest by Euclidean distance; ties go to the lower node id. Returns null when none is in range.
 */
export function snapNearest(g: Graph, idx: SnapIndex, x: number, y: number, maxDistM = 1500): SnapHit | null {
  const { cols, rows, cellStart, cellNodes } = idx;
  const cx = Math.min(cols - 1, Math.max(0, Math.floor(x / SNAP_CELL_M)));
  const cy = Math.min(rows - 1, Math.max(0, Math.floor(y / SNAP_CELL_M)));
  const maxRing = Math.floor(maxDistM / SNAP_CELL_M) + 1;
  let best = -1;
  let bestD2 = Infinity;
  for (let r = 0; r <= maxRing; r++) {
    const y0 = cy - r, y1 = cy + r, x0 = cx - r, x1 = cx + r;
    for (let yy = Math.max(0, y0); yy <= Math.min(rows - 1, y1); yy++) {
      const edgeRow = yy === y0 || yy === y1;
      const step = edgeRow || r === 0 ? 1 : x1 - x0;
      for (let xx = x0; xx <= x1; xx += step) {
        if (xx < 0 || xx >= cols) continue;
        const c = yy * cols + xx;
        for (let i = cellStart[c]; i < cellStart[c + 1]; i++) {
          const u = cellNodes[i];
          const dx = g.nodeX[u] - x, dy = g.nodeY[u] - y;
          const d2 = dx * dx + dy * dy;
          if (d2 < bestD2 || (d2 === bestD2 && u < best)) {
            bestD2 = d2;
            best = u;
          }
        }
      }
    }
    // Every cell of ring r+1 is at least r*cell away from the query point.
    if (best >= 0 && Math.sqrt(bestD2) <= r * SNAP_CELL_M) break;
  }
  if (best < 0) return null;
  const distM = Math.sqrt(bestD2);
  if (distM > maxDistM) return null;
  return { node: best, x: g.nodeX[best], y: g.nodeY[best], distM };
}
