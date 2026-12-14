// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { ZoneShapeSchema, asPlace, inZone, metresBetween, zoneBox, zoneFromGeoJson, zoneProblem, zoneToGeoJson, zoneWords, type ZoneShape } from "./zones.js";

const square: ZoneShape = { type: "polygon", points: [{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }, { lat: 1, lon: 1 }, { lat: 1, lon: 0 }] };
const depot: ZoneShape = { type: "circle", center: { lat: 13.0827, lon: 80.2707 }, radiusM: 200 };

describe("a zone", () => {
  it("knows what is inside a shape, with its edge, and what is not", () => {
    expect(inZone(square, { lat: 0.5, lon: 0.5 })).toBe(true);
    expect(inZone(square, { lat: 0.5, lon: 1.5 })).toBe(false);
    expect(inZone(square, { lat: 1, lon: 0.5 })).toBe(true);
    expect(inZone(square, { lat: 0, lon: 0 })).toBe(true);
    expect(inZone(square, { lat: -0.0001, lon: 0.5 })).toBe(false);
    // A shape with a dent: the dent is outside.
    const dent: ZoneShape = { type: "polygon", points: [{ lat: 0, lon: 0 }, { lat: 0, lon: 4 }, { lat: 4, lon: 4 }, { lat: 2, lon: 2 }, { lat: 4, lon: 0 }] };
    expect([inZone(dent, { lat: 1, lon: 2 }), inZone(dent, { lat: 3.5, lon: 2 }), inZone(dent, { lat: 3, lon: 0.5 })]).toEqual([true, false, true]);
  });
  it("knows what is inside a circle, measured over the ground", () => {
    expect(Math.round(metresBetween({ lat: 0, lon: 0 }, { lat: 0, lon: 1 }))).toBe(111195);
    expect(inZone(depot, { lat: 13.0827, lon: 80.2707 })).toBe(true);
    expect(inZone(depot, { lat: 13.0840, lon: 80.2707 })).toBe(true);
    expect(inZone(depot, { lat: 13.0850, lon: 80.2707 })).toBe(false);
  });
  it("refuses a shape that crosses itself, has too many corners, or has no inside, each with its reason", () => {
    const why = (shape: unknown) => { const r = ZoneShapeSchema.safeParse(shape); return r.success ? null : r.error.issues[0]!.message; };
    expect(why(square)).toBeNull();
    expect(why(depot)).toBeNull();
    // A bow tie: its sides cross in the middle.
    expect(why({ type: "polygon", points: [{ lat: 0, lon: 0 }, { lat: 1, lon: 1 }, { lat: 0, lon: 1 }, { lat: 1, lon: 0 }] })).toBe("This shape crosses itself. Draw its corners in order, around the edge.");
    const ring = (n: number) => Array.from({ length: n }, (_, i) => ({ lat: Math.sin((i / n) * 2 * Math.PI), lon: Math.cos((i / n) * 2 * Math.PI) }));
    expect(why({ type: "polygon", points: ring(100) })).toBeNull();
    expect(why({ type: "polygon", points: ring(101) })).toBe("A zone can have up to 100 corners. Draw it with fewer.");
    expect(why({ type: "polygon", points: ring(2) })).toBe("A shape needs at least 3 corners.");
    expect(why({ type: "polygon", points: [{ lat: 0, lon: 0 }, { lat: 1, lon: 1 }, { lat: 2, lon: 2 }] })).toMatch(/no inside/);
    expect(why({ type: "polygon", points: [{ lat: 0, lon: 0 }, { lat: 0, lon: 0 }, { lat: 1, lon: 1 }, { lat: 0, lon: 1 }] })).toMatch(/same place/);
    expect(why({ type: "circle", center: { lat: 0, lon: 0 }, radiusM: 1 })).toMatch(/at least 5 metres/);
    expect(why({ type: "circle", center: { lat: 95, lon: 0 }, radiusM: 10 })).not.toBeNull();
    expect(zoneProblem(square)).toBeNull();
  });
  it("is kept as GeoJSON and comes back the same", () => {
    expect(zoneToGeoJson(square)).toEqual({ type: "Feature", geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]] }, properties: {} });
    expect(zoneToGeoJson(depot)).toEqual({ type: "Feature", geometry: { type: "Point", coordinates: [80.2707, 13.0827] }, properties: { radius: 200 } });
    for (const shape of [square, depot]) expect(zoneFromGeoJson(zoneToGeoJson(shape))).toEqual(shape);
  });
  it("says itself in words, has a box around it, and reads a place from a value", () => {
    expect([zoneWords(square), zoneWords(depot), zoneWords({ ...depot, radiusM: 1250 })]).toEqual(["a shape with 4 corners", "a circle 400 m across", "a circle 2.5 km across"]);
    expect(zoneBox(square)).toEqual({ south: 0, north: 1, west: 0, east: 1 });
    const box = zoneBox(depot);
    expect(box.north - box.south).toBeCloseTo(0.0036, 3);
    expect([asPlace({ lat: 1, lon: 2 }), asPlace(3), asPlace(null), asPlace({ lat: "1", lon: 2 })]).toEqual([{ lat: 1, lon: 2 }, null, null, null]);
  });
});
