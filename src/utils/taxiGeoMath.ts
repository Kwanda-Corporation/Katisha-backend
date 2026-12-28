/**
 * Geometry helpers for the live-booking engine. All distances are metres on
 * the road-route polyline; "along" is the distance from the start of the trip
 * geometry to the snapped point, which is how we know whether a car has
 * already passed a pickup point.
 */

export type LngLat = [number, number];

const EARTH_RADIUS_M = 6371008.8;
const DEG = Math.PI / 180;

export function haversineMeters(a: LngLat, b: LngLat): number {
  const dLat = (b[1] - a[1]) * DEG;
  const dLng = (b[0] - a[0]) * DEG;
  const lat1 = a[1] * DEG;
  const lat2 = b[1] * DEG;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Approximate bounding box of Rwanda. A journey whose pickup AND destination
 * both fall inside it is a domestic journey (taxis + buses); anything else is
 * a regional East-African journey (buses only).
 */
export const RWANDA_BBOX = {
  minLng: 28.8,
  maxLng: 30.95,
  minLat: -2.9,
  maxLat: -1.0,
} as const;

export function isInsideRwanda(p: LngLat): boolean {
  return (
    p[0] >= RWANDA_BBOX.minLng &&
    p[0] <= RWANDA_BBOX.maxLng &&
    p[1] >= RWANDA_BBOX.minLat &&
    p[1] <= RWANDA_BBOX.maxLat
  );
}

export interface PolylineSnap {
  /** Distance from the start of the polyline to the nearest point (metres). */
  alongMeters: number;
  /** Perpendicular distance from the query point to the polyline (metres). */
  offsetMeters: number;
  /** The nearest point on the polyline. */
  point: LngLat;
  segmentIndex: number;
}

/** Total length of a polyline in metres (haversine per segment). */
export function polylineLengthMeters(coords: LngLat[]): number {
  let total = 0;
  for (let i = 1; i < coords.length; i++) total += haversineMeters(coords[i - 1], coords[i]);
  return total;
}

/**
 * Finds the nearest point on the polyline to `p` and how far along the
 * polyline it lies. Uses a local equirectangular projection around `p`'s
 * latitude — accurate at the 1–100 km scale relevant for snapping a car or
 * pickup onto a road route.
 */
export function snapPointToPolyline(p: LngLat, coords: LngLat[]): PolylineSnap | null {
  if (!Array.isArray(coords) || coords.length < 2) return null;

  const latRad = p[1] * DEG;
  const mPerLat = 111_320;
  const mPerLng = 111_320 * Math.cos(latRad);

  let best: PolylineSnap | null = null;
  let cumulative = 0;

  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i];
    const b = coords[i + 1];
    const ax = (a[0] - p[0]) * mPerLng;
    const ay = (a[1] - p[1]) * mPerLat;
    const bx = (b[0] - p[0]) * mPerLng;
    const by = (b[1] - p[1]) * mPerLat;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const len = Math.sqrt(len2);
    const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2));

    const nx = ax + dx * t;
    const ny = ay + dy * t;
    const offset = Math.sqrt(nx * nx + ny * ny);

    if (!best || offset < best.offsetMeters) {
      best = {
        alongMeters: cumulative + len * t,
        offsetMeters: offset,
        point: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t],
        segmentIndex: i,
      };
    }
    cumulative += len;
  }

  return best;
}

/** Rounds a position to ~1.1 km so unconfirmed passengers only see a car's approximate area. */
export function approximatePoint(p: LngLat): LngLat {
  return [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100];
}
