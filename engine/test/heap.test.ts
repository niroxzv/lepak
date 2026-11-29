import { describe, expect, it } from "vitest";
import { MinHeap } from "../src/heap.ts";

describe("MinHeap", () => {
  it("pops in (key, val) order and grows past its capacity", () => {
    const h = new MinHeap(4);
    let seed = 12345;
    const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0);
    const items: [number, number][] = [];
    for (let i = 0; i < 5000; i++) items.push([rnd() % 200, rnd() % 1000]);
    for (const [k, v] of items) h.push(k, v);
    expect(h.size).toBe(5000);
    const want = [...items].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    for (const [k, v] of want) {
      expect(h.peekKey()).toBe(k);
      h.pop();
      expect([h.key, h.val]).toEqual([k, v]);
    }
    expect(h.size).toBe(0);
  });

  it("interleaves push and pop and handles full u32 values", () => {
    const h = new MinHeap(2);
    h.push(0xfffffffe, 0xffffffff);
    h.push(5, 7);
    h.pop();
    expect([h.key, h.val]).toEqual([5, 7]);
    h.push(1, 2);
    h.pop();
    expect([h.key, h.val]).toEqual([1, 2]);
    h.pop();
    expect([h.key, h.val]).toEqual([0xfffffffe, 0xffffffff]);
    h.clear();
    expect(h.size).toBe(0);
  });
});
