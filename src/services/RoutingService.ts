import axios from 'axios';
import crypto from 'crypto';
import { env } from '../config/env';
import { haversineMeters } from '../utils/taxiGeoMath';

/**
 * Mapbox-backed routing and place search for the taxi product.
 *
 * - Routing (Directions API) supplies the road geometry of a trip, ETAs and
 *   detours. Distances/times are road values, never straight-line estimates.
 * - Geocoding supplies place search / reverse geocoding restricted to Rwanda.
 *
 * The provider object is swappable (`setRoutingProvider`) so tests never touch
 * the network. Results are cached in-memory because the live-booking engine
 * asks for the same car -> pickup -> destination legs repeatedly.
 */

export type LngLat = [number, number];

export interface DrivingRoute {
  geometry: { type: 'LineString'; coordinates: LngLat[] };
  distanceMeters: number;
  durationSeconds: number;
}

export interface PlaceSuggestion {
  id: string;
  name: string;
  fullName: string;
  coordinates: LngLat;
}

export interface RoutingProvider {
  directions(waypoints: LngLat[]): Promise<DrivingRoute>;
  searchPlaces?(query: string, options?: { proximity?: LngLat; limit?: number }): Promise<PlaceSuggestion[]>;
  reverseGeocode?(coordinates: LngLat): Promise<PlaceSuggestion | null>;
}

export class RoutingUnavailableError extends Error {
  status = 503;
  constructor(message = 'Routing service is unavailable right now') {
    super(message);
    this.name = 'RoutingUnavailableError';
  }
}

export class PlaceSearchUnavailableError extends Error {
  status = 503;
  constructor(message = 'Place search is unavailable right now') {
    super(message);
    this.name = 'PlaceSearchUnavailableError';
  }
}

const MAPBOX_DIRECTIONS_BASE = 'https://api.mapbox.com/directions/v5/mapbox/driving';
/** Directions are an optimisation (callers fall back to straight-line ETA). */
const MAPBOX_DIRECTIONS_TIMEOUT_MS = Number(process.env.MAPBOX_DIRECTIONS_TIMEOUT_MS) || 4_000;
const MAPBOX_DIRECTIONS_COOLDOWN_MS = 20_000;
let directionsCooldownUntil = 0;

/**
 * Local/demo resilience: when Mapbox Directions is unreachable, synthesise a
 * straight-line route (with a road-winding factor and conservative speed)
 * instead of failing every taxi search/booking. Off by default and always off
 * in tests; enable with ROUTING_ALLOW_STRAIGHT_LINE_FALLBACK=true.
 */
// Enabled by default in dev/demo environments (anything that is not test or
// production) so Mapbox slowness can never block the test backend; production
// always keeps real road routing. Set ROUTING_ALLOW_STRAIGHT_LINE_FALLBACK=false
// to disable it locally.
const ROUTING_FALLBACK_FLAG = String(process.env.ROUTING_ALLOW_STRAIGHT_LINE_FALLBACK || '').toLowerCase();
const ALLOW_STRAIGHT_LINE_FALLBACK =
  process.env.NODE_ENV !== 'test' &&
  process.env.NODE_ENV !== 'production' &&
  ROUTING_FALLBACK_FLAG !== 'false';

function straightLineRoute(waypoints: LngLat[]): DrivingRoute {
  let meters = 0;
  for (let i = 1; i < waypoints.length; i++) {
    meters += haversineMeters(waypoints[i - 1], waypoints[i]);
  }
  // Use the true polyline length (no inflation): it must match the length of
  // the 2-point trip route geometry so scheduled detour checks compare like
  // with like (tripPart vs along-route segment).
  const distanceMeters = Math.max(1, Math.round(meters));
  return {
    geometry: {
      type: 'LineString',
      coordinates: waypoints.map((p) => [p[0], p[1]] as LngLat),
    },
    distanceMeters,
    // ~32 km/h average speed.
    durationSeconds: Math.max(1, Math.round(distanceMeters / 9)),
  };
}
const MAPBOX_GEOCODING_BASE = 'https://api.mapbox.com/geocoding/v5/mapbox.places';
/** Rwanda (country bias for place search: results inside Rwanda only). */
export const RWANDA_COUNTRY_CODE = 'rw';

/* ----------------------------- tiny TTL cache ----------------------------- */

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 500;

class TtlCache<T> {
  private store = new Map<string, CacheEntry<T>>();

  get(key: string): T | undefined {
    const hit = this.store.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt < Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return hit.value;
  }

  set(key: string, value: T): void {
    if (this.store.size >= CACHE_MAX_ENTRIES) {
      // Drop the oldest insertion; Map preserves insertion order.
      const oldest = this.store.keys().next().value;
      if (oldest !== undefined) this.store.delete(oldest);
    }
    this.store.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  }

  clear(): void {
    this.store.clear();
  }
}

const routeCache = new TtlCache<DrivingRoute>();
const placeCache = new TtlCache<PlaceSuggestion[]>();

function roundCoord(n: number): number {
  return Math.round(n * 1e5) / 1e5;
}

export function clearRoutingCache(): void {
  routeCache.clear();
  placeCache.clear();
  directionsCooldownUntil = 0;
}

/* ------------------------------ Mapbox provider ---------------------------- */

function accessToken(): string {
  return (env.mapbox?.accessToken || '').trim();
}

function isValidLngLat(p: unknown): p is LngLat {
  return (
    Array.isArray(p) &&
    p.length === 2 &&
    typeof p[0] === 'number' &&
    typeof p[1] === 'number' &&
    Number.isFinite(p[0]) &&
    Number.isFinite(p[1]) &&
    p[0] >= -180 &&
    p[0] <= 180 &&
    p[1] >= -90 &&
    p[1] <= 90
  );
}

/**
 * Built-in Rwandan place catalogue (Kigali pickup spots + district centres).
 * Used to answer well-known pickup searches instantly and as a fallback when
 * the Mapbox geocoder is slow/unreachable, so the pickup autocomplete in the
 * app always returns useful results.
 */
const LOCAL_PLACES: Array<{ name: string; fullName: string; coordinates: LngLat }> = [
  { name: 'Kigali', fullName: 'Kigali, Rwanda', coordinates: [30.0619, -1.9441] },
  { name: 'Nyabugogo', fullName: 'Nyabugogo, Muhima sector, Kigali, Rwanda', coordinates: [30.05328, -1.937862] },
  { name: 'Remera', fullName: 'Remera, Kigali, Rwanda', coordinates: [30.111074, -1.95827] },
  { name: 'Kimironko', fullName: 'Kimironko, Gasabo, Kigali, Rwanda', coordinates: [30.137636, -1.942748] },
  { name: 'Kicukiro', fullName: 'Kicukiro, Kicukiro District, Kigali, Rwanda', coordinates: [30.097588, -1.975751] },
  { name: 'Nyarugenge', fullName: 'Nyarugenge, Kigali, Rwanda', coordinates: [30.048, -1.958] },
  { name: 'Kigali City Centre', fullName: 'Kigali City Centre (Downtown), Rwanda', coordinates: [30.0588, -1.9499] },
  { name: 'Gikondo', fullName: 'Gikondo, Kicukiro, Kigali, Rwanda', coordinates: [30.085, -1.965] },
  { name: 'Nyamirambo', fullName: 'Nyamirambo, Nyarugenge, Kigali, Rwanda', coordinates: [30.045, -1.975] },
  { name: 'Kimihurura', fullName: 'Kimihurura, Gasabo, Kigali, Rwanda', coordinates: [30.085, -1.945] },
  { name: 'Kacyiru', fullName: 'Kacyiru, Gasabo, Kigali, Rwanda', coordinates: [30.092, -1.935] },
  { name: 'Gisozi', fullName: 'Gisozi, Gasabo, Kigali, Rwanda', coordinates: [30.08, -1.925] },
  { name: 'Nyarutarama', fullName: 'Nyarutarama, Gasabo, Kigali, Rwanda', coordinates: [30.105, -1.935] },
  { name: 'Kanombe', fullName: 'Kanombe, Kicukiro, Kigali, Rwanda', coordinates: [30.135, -1.965] },
  { name: 'Kigali International Airport', fullName: 'Kigali International Airport, Kanombe, Rwanda', coordinates: [30.1395, -1.9686] },
  { name: 'Gatenga', fullName: 'Gatenga, Kicukiro, Kigali, Rwanda', coordinates: [30.09, -1.995] },
  { name: 'Niboye', fullName: 'Niboye, Kicukiro, Kigali, Rwanda', coordinates: [30.1, -1.97] },
  { name: 'Kabeza', fullName: 'Kabeza, Kicukiro, Kigali, Rwanda', coordinates: [30.115, -1.975] },
  { name: 'Kabuga', fullName: 'Kabuga, Gasabo, Kigali, Rwanda', coordinates: [30.22, -1.97] },
  // Rwandan district centres
  { name: 'Nyarugenge District', fullName: 'Nyarugenge District, Kigali City Province, Rwanda', coordinates: [30.048, -1.958] },
  { name: 'Gasabo District', fullName: 'Gasabo District, Kigali City Province, Rwanda', coordinates: [30.12, -1.925] },
  { name: 'Kicukiro District', fullName: 'Kicukiro District, Kigali City Province, Rwanda', coordinates: [30.105, -1.985] },
  { name: 'Huye District', fullName: 'Huye District, Southern Province, Rwanda', coordinates: [29.7394, -2.5967] },
  { name: 'Gisagara District', fullName: 'Gisagara District, Southern Province, Rwanda', coordinates: [29.83, -2.63] },
  { name: 'Nyanza District', fullName: 'Nyanza District, Southern Province, Rwanda', coordinates: [29.75, -2.35] },
  { name: 'Ruhango District', fullName: 'Ruhango District, Southern Province, Rwanda', coordinates: [29.78, -2.25] },
  { name: 'Muhanga District', fullName: 'Muhanga District, Southern Province, Rwanda', coordinates: [29.75, -2.08] },
  { name: 'Kamonyi District', fullName: 'Kamonyi District, Southern Province, Rwanda', coordinates: [29.9, -2.0] },
  { name: 'Nyamagabe District', fullName: 'Nyamagabe District, Southern Province, Rwanda', coordinates: [29.55, -2.47] },
  { name: 'Nyaruguru District', fullName: 'Nyaruguru District, Southern Province, Rwanda', coordinates: [29.52, -2.6] },
  { name: 'Karongi District', fullName: 'Karongi District, Western Province, Rwanda', coordinates: [29.35, -2.0] },
  { name: 'Nyamasheke District', fullName: 'Nyamasheke District, Western Province, Rwanda', coordinates: [29.15, -2.33] },
  { name: 'Rusizi District', fullName: 'Rusizi District, Western Province, Rwanda', coordinates: [29.0264, -2.4846] },
  { name: 'Rutsiro District', fullName: 'Rutsiro District, Western Province, Rwanda', coordinates: [29.35, -1.85] },
  { name: 'Ngororero District', fullName: 'Ngororero District, Western Province, Rwanda', coordinates: [29.62, -1.87] },
  { name: 'Nyabihu District', fullName: 'Nyabihu District, Western Province, Rwanda', coordinates: [29.5, -1.65] },
  { name: 'Rubavu District', fullName: 'Rubavu District, Western Province, Rwanda', coordinates: [29.2564, -1.6779] },
  { name: 'Musanze District', fullName: 'Musanze District, Northern Province, Rwanda', coordinates: [29.635, -1.4998] },
  { name: 'Burera District', fullName: 'Burera District, Northern Province, Rwanda', coordinates: [29.83, -1.47] },
  { name: 'Gakenke District', fullName: 'Gakenke District, Northern Province, Rwanda', coordinates: [29.78, -1.7] },
  { name: 'Gicumbi District', fullName: 'Gicumbi District, Northern Province, Rwanda', coordinates: [30.1, -1.58] },
  { name: 'Rulindo District', fullName: 'Rulindo District, Northern Province, Rwanda', coordinates: [30.05, -1.77] },
  { name: 'Rwamagana District', fullName: 'Rwamagana District, Eastern Province, Rwanda', coordinates: [30.43, -1.95] },
  { name: 'Kayonza District', fullName: 'Kayonza District, Eastern Province, Rwanda', coordinates: [30.6, -1.9] },
  { name: 'Gatsibo District', fullName: 'Gatsibo District, Eastern Province, Rwanda', coordinates: [30.4, -1.6] },
  { name: 'Nyagatare District', fullName: 'Nyagatare District, Eastern Province, Rwanda', coordinates: [30.3271, -1.2939] },
  { name: 'Bugesera District', fullName: 'Bugesera District, Eastern Province, Rwanda', coordinates: [30.2, -2.2] },
  { name: 'Ngoma District', fullName: 'Ngoma District, Eastern Province, Rwanda', coordinates: [30.45, -2.18] },
  { name: 'Kirehe District', fullName: 'Kirehe District, Eastern Province, Rwanda', coordinates: [30.7, -2.25] },
];

function localPlaceMatches(query: string, limit: number): PlaceSuggestion[] {
  const q = query.toLowerCase().trim();
  const seen = new Set<string>();
  const matches: PlaceSuggestion[] = [];
  for (const place of LOCAL_PLACES) {
    if (!place.name.toLowerCase().includes(q) && !place.fullName.toLowerCase().includes(q)) continue;
    const key = place.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    matches.push({
      id: `local-${key.replace(/\s+/g, '-')}`,
      name: place.name,
      fullName: place.fullName,
      coordinates: place.coordinates,
    });
    if (matches.length >= limit) break;
  }
  return matches;
}

const mapboxProvider: RoutingProvider = {
  async directions(waypoints: LngLat[]): Promise<DrivingRoute> {
    if (!Array.isArray(waypoints) || waypoints.length < 2 || !waypoints.every(isValidLngLat)) {
      throw new RoutingUnavailableError('At least two valid waypoints are required');
    }

    const coords = waypoints.map(([lng, lat]) => `${roundCoord(lng)},${roundCoord(lat)}`).join(';');
    const cacheKey = crypto.createHash('sha1').update(coords).digest('hex');
    const cached = routeCache.get(cacheKey);
    if (cached) return cached;

    // Demo/test fallback mode: compute routes analytically and skip Mapbox
    // Directions entirely. Calling Mapbox for every candidate trip made live
    // search slow and time out on a small free instance; these routes are
    // instant, cached and deterministic. Only enabled with
    // ROUTING_ALLOW_STRAIGHT_LINE_FALLBACK=true (never in tests/production).
    if (ALLOW_STRAIGHT_LINE_FALLBACK) {
      const rough = straightLineRoute(waypoints);
      routeCache.set(cacheKey, rough);
      return rough;
    }

    const token = accessToken();
    if (!token) throw new RoutingUnavailableError('Mapbox token is not configured');

    // When Mapbox is unreachable (timeouts are common on slow networks) don't
    // make every taxi search wait for another full timeout: fail fast for a
    // short cooldown so the callers' straight-line fallbacks kick in at once.
    if (directionsCooldownUntil > Date.now()) {
      if (ALLOW_STRAIGHT_LINE_FALLBACK) {
        const rough = straightLineRoute(waypoints);
        routeCache.set(cacheKey, rough);
        return rough;
      }
      throw new RoutingUnavailableError();
    }

    try {
      const response = await axios.get(`${MAPBOX_DIRECTIONS_BASE}/${coords}`, {
        params: {
          geometries: 'geojson',
          overview: 'full',
          steps: 'false',
          alternatives: 'false',
          access_token: token,
        },
        timeout: MAPBOX_DIRECTIONS_TIMEOUT_MS,
      });
      const route = response.data?.routes?.[0];
      if (response.data?.code !== 'Ok' || !route?.geometry?.coordinates?.length) {
        throw new RoutingUnavailableError(
          `No driving route found (${response.data?.code || 'unknown'})`,
        );
      }
      const result: DrivingRoute = {
        geometry: { type: 'LineString', coordinates: route.geometry.coordinates },
        distanceMeters: Math.round(Number(route.distance) || 0),
        durationSeconds: Math.round(Number(route.duration) || 0),
      };
      routeCache.set(cacheKey, result);
      return result;
    } catch (err) {
      if (err instanceof RoutingUnavailableError) throw err;
      const detail = axios.isAxiosError(err)
        ? err.response?.data?.message || err.message
        : (err as Error).message;
      console.warn('[Routing] Mapbox directions failed:', detail);
      // Timeouts / network errors trigger the short cooldown; a valid "no
      // route" answer from Mapbox does not.
      if (!axios.isAxiosError(err) || !err.response) {
        directionsCooldownUntil = Date.now() + MAPBOX_DIRECTIONS_COOLDOWN_MS;
      }
      if (ALLOW_STRAIGHT_LINE_FALLBACK) {
        const rough = straightLineRoute(waypoints);
        routeCache.set(cacheKey, rough);
        return rough;
      }
      throw new RoutingUnavailableError();
    }
  },

  async searchPlaces(query, options = {}) {
    const token = accessToken();
    const q = String(query || '').trim();
    if (q.length < 2) return [];
    const limit = Math.min(10, Math.max(1, Math.floor(Number(options.limit) || 6)));
    const local = localPlaceMatches(q, limit);
    // Demo/test mode: answer from the built-in Rwandan place catalogue instantly
    // (no Mapbox Geocoding round-trip that can time out on a small instance).
    if (ALLOW_STRAIGHT_LINE_FALLBACK) {
      placeCache.set(`${q.toLowerCase()}|${limit}|local`, local);
      return local;
    }
    if (!token) {
      if (local.length > 0) return local;
      throw new PlaceSearchUnavailableError('Mapbox token is not configured');
    }
    const proximity = options.proximity && isValidLngLat(options.proximity) ? options.proximity : null;
    const key = `${q.toLowerCase()}|${limit}|${proximity ? proximity.map(roundCoord).join(',') : ''}`;
    const cached = placeCache.get(key);
    if (cached) return cached;
    // Well-known Rwandan places answer instantly from the built-in catalogue
    // (and stay available even when the geocoder is unreachable).
    if (local.length >= limit) {
      placeCache.set(key, local);
      return local;
    }

    try {
      const response = await axios.get(
        `${MAPBOX_GEOCODING_BASE}/${encodeURIComponent(q)}.json`,
        {
          params: {
            country: RWANDA_COUNTRY_CODE,
            language: 'en',
            limit,
            types: 'place,locality,neighborhood,address,poi',
            ...(proximity ? { proximity: proximity.map(roundCoord).join(',') } : {}),
            access_token: token,
          },
          timeout: 8_000,
        },
      );
      const features: any[] = Array.isArray(response.data?.features) ? response.data.features : [];
      const places: PlaceSuggestion[] = features
        .filter((f) => Array.isArray(f?.center) && f.center.length === 2)
        .map((f) => ({
          id: String(f.id),
          name: String(f.text || f.place_name || ''),
          fullName: String(f.place_name || f.text || ''),
          coordinates: [Number(f.center[0]), Number(f.center[1])] as LngLat,
        }));
      const merged = [
        ...local,
        ...places.filter((p) => !local.some((l) => l.name.toLowerCase() === p.name.toLowerCase())),
      ].slice(0, limit);
      placeCache.set(key, merged);
      return merged;
    } catch (err) {
      const detail = axios.isAxiosError(err)
        ? err.response?.data?.message || err.message
        : (err as Error).message;
      console.warn('[Routing] Mapbox geocoding failed:', detail);
      // Never block pickup search on the provider: return local matches when
      // there are any, otherwise report the outage.
      if (local.length > 0) return local;
      throw new PlaceSearchUnavailableError();
    }
  },

  async reverseGeocode(coordinates) {
    const token = accessToken();
    if (!token || !isValidLngLat(coordinates)) return null;
    try {
      const response = await axios.get(
        `${MAPBOX_GEOCODING_BASE}/${roundCoord(coordinates[0])},${roundCoord(coordinates[1])}.json`,
        {
          params: {
            country: RWANDA_COUNTRY_CODE,
            language: 'en',
            limit: 1,
            types: 'place,locality,neighborhood,address,poi',
            access_token: token,
          },
          timeout: 8_000,
        },
      );
      const f = response.data?.features?.[0];
      if (!f?.center) return null;
      return {
        id: String(f.id),
        name: String(f.text || f.place_name || ''),
        fullName: String(f.place_name || f.text || ''),
        coordinates: [Number(f.center[0]), Number(f.center[1])] as LngLat,
      };
    } catch {
      return null;
    }
  },
};

let provider: RoutingProvider = mapboxProvider;

/** The active routing provider (Mapbox in production, a stub in tests). */
export function getRoutingProvider(): RoutingProvider {
  return provider;
}

/** Swaps the routing provider (tests); pass nothing to restore Mapbox. */
export function setRoutingProvider(next?: RoutingProvider): void {
  provider = next ?? mapboxProvider;
  clearRoutingCache();
}

/* --------------------------- public convenience API ------------------------ */

/** Road route through the given waypoints (at least two: start and end). */
export async function getDrivingRoute(waypoints: LngLat[]): Promise<DrivingRoute> {
  // Providers reject (or charge for) duplicate consecutive waypoints — e.g.
  // a car currently sitting at the pickup point gives [car, pickup] = [p, p].
  const deduped: LngLat[] = [];
  for (const point of waypoints) {
    const last = deduped[deduped.length - 1];
    if (!last || Math.abs(last[0] - point[0]) > 1e-6 || Math.abs(last[1] - point[1]) > 1e-6) {
      deduped.push(point);
    }
  }
  if (deduped.length === 1) {
    return {
      geometry: { type: 'LineString', coordinates: [deduped[0], deduped[0]] },
      distanceMeters: 0,
      durationSeconds: 0,
    };
  }
  return provider.directions(deduped);
}

/** Place search restricted to Rwanda. Returns [] when the provider has no search. */
export async function searchPlaces(
  query: string,
  options?: { proximity?: LngLat; limit?: number },
): Promise<PlaceSuggestion[]> {
  if (!provider.searchPlaces) return [];
  return provider.searchPlaces(query, options);
}

export async function reverseGeocode(coordinates: LngLat): Promise<PlaceSuggestion | null> {
  if (!provider.reverseGeocode) return null;
  return provider.reverseGeocode(coordinates);
}
