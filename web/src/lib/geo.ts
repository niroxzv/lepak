/** Even-odd point-in-polygon over a polygon's rings (ring 0 outer, the rest holes). Rings are flat [x0,y0,x1,y1,...]. */
export function inPolygon(x: number, y: number, rings: number[][]): boolean {
  let inside = false;
  for (const r of rings) {
    const n = r.length / 2;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      const xi = r[2 * i]!, yi = r[2 * i + 1]!, xj = r[2 * j]!, yj = r[2 * j + 1]!;
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

export function inAnyPolygon(x: number, y: number, polys: number[][][]): boolean {
  for (const p of polys) if (inPolygon(x, y, p)) return true;
  return false;
}
