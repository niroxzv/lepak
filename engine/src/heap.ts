/**
 * Binary min-heap on growable typed arrays. key = u32 (Ds), val = u32 (friend*N + node).
 * Order is (key, val) so pops are canonical: ties go to the lower value, which makes the
 * per-friend settle order identical in a joint search and in a stand-alone one.
 * No allocation per push/pop (arrays double when full). Pop results are read from `key`/`val`.
 */
export class MinHeap {
  keys: Uint32Array;
  vals: Uint32Array;
  size = 0;
  /** Set by pop(). */
  key = 0;
  val = 0;

  constructor(capacity = 1 << 12) {
    this.keys = new Uint32Array(capacity);
    this.vals = new Uint32Array(capacity);
  }

  clear(): void {
    this.size = 0;
  }

  /** Smallest key, only valid when size > 0. */
  peekKey(): number {
    return this.keys[0];
  }

  private grow(): void {
    const n = this.keys.length * 2;
    const k = new Uint32Array(n);
    const v = new Uint32Array(n);
    k.set(this.keys);
    v.set(this.vals);
    this.keys = k;
    this.vals = v;
  }

  push(key: number, val: number): void {
    if (this.size === this.keys.length) this.grow();
    const K = this.keys, V = this.vals;
    let i = this.size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (K[p] < key || (K[p] === key && V[p] <= val)) break;
      K[i] = K[p];
      V[i] = V[p];
      i = p;
    }
    K[i] = key;
    V[i] = val;
  }

  /** Remove the smallest entry into this.key / this.val. Only call when size > 0. */
  pop(): void {
    const K = this.keys, V = this.vals;
    this.key = K[0];
    this.val = V[0];
    const n = --this.size;
    if (n === 0) return;
    const lk = K[n], lv = V[n];
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      if (l >= n) break;
      const r = l + 1;
      const m = r < n && (K[r] < K[l] || (K[r] === K[l] && V[r] < V[l])) ? r : l;
      if (K[m] > lk || (K[m] === lk && V[m] >= lv)) break;
      K[i] = K[m];
      V[i] = V[m];
      i = m;
    }
    K[i] = lk;
    V[i] = lv;
  }
}
