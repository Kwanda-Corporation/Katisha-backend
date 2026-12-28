import { GeoPoint, LngLat } from '../models/taxiGeo';

/**
 * Normalises the coordinate shapes clients send into `[lng, lat]` /
 * GeoJSON Points. Accepts `{ lng, lat }`, `{ longitude, latitude }`,
 * `{ coordinates: [lng, lat] }` or a bare `[lng, lat]` pair, and rejects
 * anything outside valid longitude/latitude bounds.
 */
export function parseLngLatInput(value: unknown): LngLat | null {
  if (value === null || value === undefined) return null;
  let lng: unknown;
  let lat: unknown;

  if (Array.isArray(value) && value.length === 2) {
    [lng, lat] = value;
  } else if (typeof value === 'object') {
    const v = value as Record<string, unknown>;
    if (Array.isArray(v.coordinates) && v.coordinates.length === 2) {
      [lng, lat] = v.coordinates;
    } else {
      lng = v.lng ?? v.lon ?? v.longitude;
      lat = v.lat ?? v.latitude;
    }
  }

  if (
    typeof lng !== 'number' ||
    typeof lat !== 'number' ||
    !Number.isFinite(lng) ||
    !Number.isFinite(lat) ||
    lng < -180 ||
    lng > 180 ||
    lat < -90 ||
    lat > 90
  ) {
    return null;
  }
  return [lng, lat];
}

export function toGeoPoint(value: unknown): GeoPoint | null {
  const coordinates = parseLngLatInput(value);
  return coordinates ? { type: 'Point', coordinates } : null;
}
