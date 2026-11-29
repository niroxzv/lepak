import { describe, expect, it } from "vitest";
import { decodeGroup, encodeGroup, shareUrl } from "./share";
import { openUrl, previewMode, previewUrl } from "./google";
import { nearestPlace } from "./places";
import { inPolygon } from "./geo";

describe("share hash", () => {
  const group = {
    rule: "fair" as const,
    friends: [
      { name: "Jun", lat: 1.33312, lon: 103.74221, label: "Jurong East" },
      { name: "Mei Ling \u{1F600}", lat: 1.436, lon: 103.786, label: "Woodlands" },
    ],
  };
  it("round trips, rounding places to 3 decimals", () => {
    const back = decodeGroup("#g=" + encodeGroup(group));
    expect(back).toEqual({
      rule: "fair",
      friends: [
        { name: "Jun", lat: 1.333, lon: 103.742, label: "Jurong East" },
        { name: "Mei Ling \u{1F600}", lat: 1.436, lon: 103.786, label: "Woodlands" },
      ],
    });
  });
  it("rejects junk", () => {
    expect(decodeGroup("")).toBeNull();
    expect(decodeGroup("#g=%%%")).toBeNull();
    expect(decodeGroup("#g=abc")).toBeNull();
    expect(decodeGroup("#x=" + encodeGroup(group))).toBeNull();
  });
  it("rejects a group outside 2..6 friends or outside Singapore", () => {
    expect(decodeGroup("#g=" + encodeGroup({ rule: "fair", friends: [group.friends[0]!] }))).toBeNull();
    expect(decodeGroup("#g=" + encodeGroup({ rule: "fair", friends: [group.friends[0]!, { name: "Far", lat: 51.5, lon: -0.1, label: "x" }] }))).toBeNull();
  });
  it("builds a url without a previous hash", () => {
    expect(shareUrl("https://x.test/?a=1#old", group)).toMatch(/^https:\/\/x\.test\/\?a=1#g=[A-Za-z0-9_-]+$/);
  });
});

describe("google urls", () => {
  it("open url is the keyless Maps URL", () => {
    expect(openUrl(1.35081, 103.8485)).toBe("https://www.google.com/maps/search/?api=1&query=1.35081%2C103.84850");
  });
  it("preview is the official embed only with mode=embed and a key", () => {
    expect(previewUrl(1.3508, 103.8485, "embed", "KEY 1")).toBe("https://www.google.com/maps/embed/v1/place?key=KEY%201&q=1.35080,103.84850&zoom=16");
    expect(previewUrl(1.3508, 103.8485, "embed", "")).toBeNull();
    expect(previewUrl(1.3508, 103.8485, "mini", "KEY")).toBeNull();
    expect(previewUrl(1.3508, 103.8485, undefined, "KEY")).toBeNull();
  });
  it("preview mode defaults to OneMap tiles", () => {
    expect(previewMode(undefined)).toBe("onemap");
    expect(previewMode("onemap")).toBe("onemap");
    expect(previewMode("mini")).toBe("mini");
    expect(previewMode("embed")).toBe("embed");
  });
});

describe("nearest place", () => {
  const places = { format: 1 as const, buildId: 1, name: ["A", "B", "C"], kind: [0, 1, 2], x: [0, 1000, 5000], y: [0, 0, 5000] };
  it("finds the closest area", () => {
    expect(nearestPlace(places, 900, 100)).toMatchObject({ name: "B", index: 1 });
    expect(nearestPlace(places, 4000, 4500)?.name).toBe("C");
  });
  it("returns null for no places", () => {
    expect(nearestPlace({ ...places, name: [], kind: [], x: [], y: [] }, 0, 0)).toBeNull();
  });
});

describe("point in polygon", () => {
  const square = [0, 0, 10, 0, 10, 10, 0, 10];
  const hole = [4, 4, 6, 4, 6, 6, 4, 6];
  it("handles holes (even-odd)", () => {
    expect(inPolygon(2, 2, [square, hole])).toBe(true);
    expect(inPolygon(5, 5, [square, hole])).toBe(false);
    expect(inPolygon(20, 5, [square, hole])).toBe(false);
  });
});
