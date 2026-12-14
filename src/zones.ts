// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

/**
 * Zones (spec 027): a named area of a Space, drawn on a map. Described once here: what a zone may be,
 * whether a place is inside it, and how it is kept (GeoJSON). Nothing here needs Node: the browser
 * imports it as `@boodskap/core/zones`.
 */
export const MAX_ZONE_POINTS = 100;
/** A Space has this many zones at most: every location that arrives is tried against each. */
export const MAX_ZONES = 200;
/** How many colours zones are drawn in. A zone keeps the number of its colour. */
export const ZONE_COLOURS = 6;

export const PlaceSchema = z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) });
export type Place = z.infer<typeof PlaceSchema>;

const Circle = z.object({
  type: z.literal("circle"),
  center: PlaceSchema,
  radiusM: z.number().min(5, "A circle must be at least 5 metres wide.").max(500_000, "A circle can be up to 500 km wide.").describe("How far it reaches from its middle, in metres."),
});
const Polygon = z.object({
  type: z.literal("polygon"),
  points: z.array(PlaceSchema).min(3, "A shape needs at least 3 corners.").max(MAX_ZONE_POINTS, `A zone can have up to ${MAX_ZONE_POINTS} corners. Draw it with fewer.`).describe("Its corners in order, around the edge. The last joins the first."),
});
export type ZoneShape = z.infer<typeof Circle> | z.infer<typeof Polygon>;

const turn = (a: Place, b: Place, c: Place) => Math.sign((b.lon - a.lon) * (c.lat - a.lat) - (b.lat - a.lat) * (c.lon - a.lon));
const within = (a: Place, b: Place, p: Place) => Math.min(a.lon, b.lon) <= p.lon && p.lon <= Math.max(a.lon, b.lon) && Math.min(a.lat, b.lat) <= p.lat && p.lat <= Math.max(a.lat, b.lat);
/** Do the lines a-b and c-d meet? */
function meet(a: Place, b: Place, c: Place, d: Place): boolean {
  const [t1, t2, t3, t4] = [turn(a, b, c), turn(a, b, d), turn(c, d, a), turn(c, d, b)];
  if (t1 !== t2 && t3 !== t4) return true;
  return (t1 === 0 && within(a, b, c)) || (t2 === 0 && within(a, b, d)) || (t3 === 0 && within(c, d, a)) || (t4 === 0 && within(c, d, b));
}

/** What is wrong with a shape, in words, or null. A shape must not cross itself and must enclose some ground. */
export function zoneProblem(shape: ZoneShape): string | null {
  if (shape.type === "circle") return null;
  const p = shape.points;
  const n = p.length;
  if (n > MAX_ZONE_POINTS) return `A zone can have up to ${MAX_ZONE_POINTS} corners. Draw it with fewer.`;
  if (n < 3) return "A shape needs at least 3 corners.";
  for (let i = 0; i < n; i++) if (p[i]!.lat === p[(i + 1) % n]!.lat && p[i]!.lon === p[(i + 1) % n]!.lon) return "Two corners next to each other are in the same place. Take one away.";
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      // Sides that share a corner always touch there.
      if (j === i + 1 || (i === 0 && j === n - 1)) continue;
      if (meet(p[i]!, p[(i + 1) % n]!, p[j]!, p[(j + 1) % n]!)) return "This shape crosses itself. Draw its corners in order, around the edge.";
    }
  }
  let area = 0;
  for (let i = 0; i < n; i++) area += p[i]!.lon * p[(i + 1) % n]!.lat - p[(i + 1) % n]!.lon * p[i]!.lat;
  if (Math.abs(area) < 1e-12) return "This shape has no inside: its corners are all on one line.";
  return null;
}

export const ZoneShapeSchema = z.discriminatedUnion("type", [Circle, Polygon]).superRefine((shape, ctx) => {
  const problem = zoneProblem(shape);
  if (problem) ctx.addIssue({ code: "custom", path: ["points"], message: problem });
});

const EARTH_M = 6_371_008.8;
const rad = (deg: number) => (deg * Math.PI) / 180;
/** Metres between two places, over the ground. */
export function metresBetween(a: Place, b: Place): number {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Is the place inside the zone? On the edge counts as inside. */
export function inZone(shape: ZoneShape, place: Place): boolean {
  if (shape.type === "circle") return metresBetween(shape.center, place) <= shape.radiusM;
  const p = shape.points;
  let inside = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const [a, b] = [p[i]!, p[j]!];
    if (turn(a, b, place) === 0 && within(a, b, place)) return true;
    if (a.lat > place.lat !== b.lat > place.lat && place.lon < ((b.lon - a.lon) * (place.lat - a.lat)) / (b.lat - a.lat) + a.lon) inside = !inside;
  }
  return inside;
}
/** A value of a location Signal, if it is one. */
export const asPlace = (value: unknown): Place | null => {
  const v = value as { lat?: unknown; lon?: unknown } | null;
  return v !== null && typeof v === "object" && typeof v.lat === "number" && typeof v.lon === "number" ? { lat: v.lat, lon: v.lon } : null;
};

/** The smallest box around a zone, for showing all of it on a map. */
export function zoneBox(shape: ZoneShape): { south: number; north: number; west: number; east: number } {
  if (shape.type === "circle") {
    const dLat = (shape.radiusM / EARTH_M) * (180 / Math.PI);
    const dLon = dLat / Math.max(0.01, Math.cos(rad(shape.center.lat)));
    return { south: shape.center.lat - dLat, north: shape.center.lat + dLat, west: shape.center.lon - dLon, east: shape.center.lon + dLon };
  }
  const lats = shape.points.map((p) => p.lat);
  const lons = shape.points.map((p) => p.lon);
  return { south: Math.min(...lats), north: Math.max(...lats), west: Math.min(...lons), east: Math.max(...lons) };
}

/**
 * A zone as GeoJSON, which is how it is kept: a Polygon, or for a circle a Point with `radius` (metres)
 * among its properties, as GeoJSON has no circle.
 */
export type ZoneGeoJson = {
  type: "Feature";
  geometry: { type: "Polygon"; coordinates: [number, number][][] } | { type: "Point"; coordinates: [number, number] };
  properties: { radius?: number };
};
export function zoneToGeoJson(shape: ZoneShape): ZoneGeoJson {
  if (shape.type === "circle") return { type: "Feature", geometry: { type: "Point", coordinates: [shape.center.lon, shape.center.lat] }, properties: { radius: shape.radiusM } };
  const ring = shape.points.map((p) => [p.lon, p.lat] as [number, number]);
  return { type: "Feature", geometry: { type: "Polygon", coordinates: [[...ring, ring[0]!]] }, properties: {} };
}
export function zoneFromGeoJson(feature: ZoneGeoJson): ZoneShape {
  if (feature.geometry.type === "Point") return { type: "circle", center: { lat: feature.geometry.coordinates[1], lon: feature.geometry.coordinates[0] }, radiusM: feature.properties.radius ?? 100 };
  const ring = feature.geometry.coordinates[0] ?? [];
  return { type: "polygon", points: ring.slice(0, -1).map(([lon, lat]) => ({ lat, lon })) };
}

/** A zone's shape in a few words: "a circle 200 m across", "a shape with 5 corners". */
export function zoneWords(shape: ZoneShape): string {
  if (shape.type === "polygon") return `a shape with ${shape.points.length} corners`;
  const across = shape.radiusM * 2;
  return `a circle ${across >= 1000 ? `${Math.round(across / 100) / 10} km` : `${Math.round(across)} m`} across`;
}
