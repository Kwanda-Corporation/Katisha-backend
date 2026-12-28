import { Schema } from 'mongoose';

/** [longitude, latitude] — GeoJSON order. */
export type LngLat = [number, number];

export interface GeoPoint {
  type: 'Point';
  coordinates: LngLat;
}

export interface GeoLineString {
  type: 'LineString';
  coordinates: LngLat[];
}

function isValidLngLat(value: unknown): value is LngLat {
  if (!Array.isArray(value) || value.length !== 2) return false;
  const [lng, lat] = value;
  return (
    typeof lng === 'number' &&
    typeof lat === 'number' &&
    Number.isFinite(lng) &&
    Number.isFinite(lat) &&
    lng >= -180 &&
    lng <= 180 &&
    lat >= -90 &&
    lat <= 90
  );
}

/**
 * GeoJSON Point sub-schema (2dsphere-indexable). Every coordinate pair in the
 * taxi models goes through this validation so a bad point can never poison a
 * 2dsphere index or the route-progress maths.
 */
export const geoPointSchema = new Schema<GeoPoint>(
  {
    type: { type: String, enum: ['Point'], default: 'Point', required: true },
    coordinates: {
      type: [Number],
      required: true,
      validate: {
        validator: isValidLngLat,
        message: 'coordinates must be [longitude, latitude]',
      },
    },
  },
  { _id: false },
);

/** GeoJSON LineString sub-schema: the road route geometry of a trip. */
export const geoLineStringSchema = new Schema<GeoLineString>(
  {
    type: { type: String, enum: ['LineString'], default: 'LineString', required: true },
    coordinates: {
      type: [[Number]],
      required: true,
      validate: {
        validator: (value: unknown) =>
          Array.isArray(value) && value.length >= 2 && value.every(isValidLngLat),
        message: 'LineString needs at least two [longitude, latitude] points',
      },
    },
  },
  { _id: false },
);
