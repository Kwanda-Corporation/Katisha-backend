import { getSetting } from './SystemSettingService';

/**
 * Configurable taxi rules. Every value lives in the `SystemSetting`
 * key/value collection (editable without a deploy) and falls back to the
 * agreed defaults when the row is missing or holds an invalid value.
 */
export const TAXI_SETTING_KEYS = {
  /** Maximum detour (km) allowed between the trip route and a passenger's pickup/drop-off. */
  MAX_DETOUR_KM: 'taxi_max_detour_km',
  /** Seconds a driver has to answer a live (car-on-the-road) request (10 minutes). */
  ACCEPT_WINDOW_LIVE_SEC: 'taxi_accept_window_live_sec',
  /** Seconds a driver has to answer a scheduled request (10 minutes). */
  ACCEPT_WINDOW_SCHEDULED_SEC: 'taxi_accept_window_scheduled_sec',
  /** A driver location older than this is stale and cannot back a live booking. */
  LOCATION_STALE_SEC: 'taxi_location_stale_sec',
  /** Katisha commission as a percentage of the taxi fare. */
  COMMISSION_RATE_PCT: 'taxi_commission_rate',
  /** Free cancellation window before scheduled pickup (minutes). */
  FREE_CANCEL_BEFORE_MIN: 'taxi_free_cancel_before_min',
  /** How long a driver waits at the pickup before marking the passenger a no-show. */
  DRIVER_ARRIVAL_WAIT_MIN: 'taxi_driver_arrival_wait_min',
  /** Radius (m) from the passenger's destination at which a started ride auto-completes. */
  AUTO_COMPLETE_RADIUS_M: 'taxi_auto_complete_radius_m',
} as const;

export interface TaxiSettings {
  maxDetourKm: number;
  acceptWindowLiveSec: number;
  acceptWindowScheduledSec: number;
  locationStaleSec: number;
  commissionRatePct: number;
  freeCancelBeforeMin: number;
  driverArrivalWaitMin: number;
  autoCompleteRadiusM: number;
}

export const TAXI_SETTING_DEFAULTS: TaxiSettings = {
  maxDetourKm: 2,
  // Drivers get 10 minutes to confirm or reject a request before it expires.
  acceptWindowLiveSec: 600,
  acceptWindowScheduledSec: 600,
  locationStaleSec: 60,
  commissionRatePct: 10,
  freeCancelBeforeMin: 60,
  driverArrivalWaitMin: 10,
  // The ride in progress completes automatically once the car is this close
  // to the passenger's destination pin.
  autoCompleteRadiusM: 250,
};

function positiveNumber(value: unknown, fallback: number, max?: number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  if (max !== undefined && n > max) return fallback;
  return n;
}

function nonNegativeNumber(value: unknown, fallback: number, max?: number): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  if (max !== undefined && n > max) return fallback;
  return n;
}

/** Reads the taxi settings (missing/invalid rows fall back to the defaults). */
export async function getTaxiSettings(): Promise<TaxiSettings> {
  const [
    maxDetourKm,
    acceptWindowLiveSec,
    acceptWindowScheduledSec,
    locationStaleSec,
    commissionRatePct,
    freeCancelBeforeMin,
    driverArrivalWaitMin,
    autoCompleteRadiusM,
  ] = await Promise.all([
    getSetting<unknown>(TAXI_SETTING_KEYS.MAX_DETOUR_KM, TAXI_SETTING_DEFAULTS.maxDetourKm),
    getSetting<unknown>(
      TAXI_SETTING_KEYS.ACCEPT_WINDOW_LIVE_SEC,
      TAXI_SETTING_DEFAULTS.acceptWindowLiveSec,
    ),
    getSetting<unknown>(
      TAXI_SETTING_KEYS.ACCEPT_WINDOW_SCHEDULED_SEC,
      TAXI_SETTING_DEFAULTS.acceptWindowScheduledSec,
    ),
    getSetting<unknown>(TAXI_SETTING_KEYS.LOCATION_STALE_SEC, TAXI_SETTING_DEFAULTS.locationStaleSec),
    getSetting<unknown>(
      TAXI_SETTING_KEYS.COMMISSION_RATE_PCT,
      TAXI_SETTING_DEFAULTS.commissionRatePct,
    ),
    getSetting<unknown>(
      TAXI_SETTING_KEYS.FREE_CANCEL_BEFORE_MIN,
      TAXI_SETTING_DEFAULTS.freeCancelBeforeMin,
    ),
    getSetting<unknown>(
      TAXI_SETTING_KEYS.DRIVER_ARRIVAL_WAIT_MIN,
      TAXI_SETTING_DEFAULTS.driverArrivalWaitMin,
    ),
    getSetting<unknown>(
      TAXI_SETTING_KEYS.AUTO_COMPLETE_RADIUS_M,
      TAXI_SETTING_DEFAULTS.autoCompleteRadiusM,
    ),
  ]);

  return {
    maxDetourKm: positiveNumber(maxDetourKm, TAXI_SETTING_DEFAULTS.maxDetourKm, 100),
    acceptWindowLiveSec: positiveNumber(
      acceptWindowLiveSec,
      TAXI_SETTING_DEFAULTS.acceptWindowLiveSec,
      3600,
    ),
    acceptWindowScheduledSec: positiveNumber(
      acceptWindowScheduledSec,
      TAXI_SETTING_DEFAULTS.acceptWindowScheduledSec,
      7 * 24 * 3600,
    ),
    locationStaleSec: positiveNumber(
      locationStaleSec,
      TAXI_SETTING_DEFAULTS.locationStaleSec,
      3600,
    ),
    commissionRatePct: nonNegativeNumber(
      commissionRatePct,
      TAXI_SETTING_DEFAULTS.commissionRatePct,
      100,
    ),
    freeCancelBeforeMin: nonNegativeNumber(
      freeCancelBeforeMin,
      TAXI_SETTING_DEFAULTS.freeCancelBeforeMin,
      7 * 24 * 60,
    ),
    driverArrivalWaitMin: positiveNumber(
      driverArrivalWaitMin,
      TAXI_SETTING_DEFAULTS.driverArrivalWaitMin,
      240,
    ),
    autoCompleteRadiusM: positiveNumber(
      autoCompleteRadiusM,
      TAXI_SETTING_DEFAULTS.autoCompleteRadiusM,
      5000,
    ),
  };
}
