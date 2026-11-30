import axios from 'axios';

/**
 * RWF exchange rates.
 *
 * Fares, fees and settlements are always kept in RWF (the ledger currency).
 * When a traveller pays with a mobile-money wallet in another currency we have
 * to convert the charge to that currency, and the same table is sent to the
 * Flutter app so it can show the amount the customer will actually be asked for.
 *
 * The table used to be a hand-maintained constant and several entries were an
 * order of magnitude off (e.g. 1 UGX was stored as 3.7 RWF when it is ~0.35
 * RWF), so a 37,000 RWF fare was displayed as 10,000 UGX. Rates are now pulled
 * from a free public FX feed on a timer, with a corrected static table as the
 * offline fallback. An operator can still pin a currency without a deploy with
 * `FX_RWF_PER_<CURRENCY>` (e.g. `FX_RWF_PER_KES=11.36`).
 */

/** RWF value of one unit of each currency. Real-world fallback (Nov 2026). */
const FALLBACK_RWF_PER_UNIT: Record<string, number> = {
  RWF: 1,
  USD: 1479.54,
  KES: 11.36,
  UGX: 0.3511,
  TZS: 0.5511,
  ZMW: 70.79,
  XAF: 2.4669,
  XOF: 2.4669,
  CDF: 0.6396,
  GHS: 125.19,
  NGN: 1.088,
  MWK: 0.8514,
  MZN: 23.247,
  SLE: 64.42,
  LRD: 9.018,
  GMD: 19.78,
  ETB: 9.145,
  LSL: 85.19,
  BIF: 0.4927,
  MGA: 0.3213,
  ZAR: 85.19,
  EUR: 1618.2,
  GBP: 1938.0,
};

/** Free, key-less feed that includes RWF and every pawaPay currency. */
const RATES_URL = 'https://open.er-api.com/v6/latest/USD';
const FETCH_TIMEOUT_MS = 8000;
const REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** Latest live table (RWF per unit), or empty until the first fetch succeeds. */
let liveRwfPerUnit: Record<string, number> = {};
let refreshTimer: ReturnType<typeof setInterval> | null = null;
let lastRefreshErrorLogged = false;

/** An operator override wins over both live and fallback rates. */
function envOverride(code: string): number | null {
  const raw = process.env[`FX_RWF_PER_${code}`];
  if (raw == null || raw === '') return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** `{ USD: 1479.54, KES: 11.36, ... }` from an API table keyed by USD. */
function toRwfPerUnit(usdRates: Record<string, unknown>): Record<string, number> {
  const usdRwf = Number(usdRates.RWF);
  if (!Number.isFinite(usdRwf) || usdRwf <= 0) return {};

  const table: Record<string, number> = { RWF: 1 };
  for (const [code, amount] of Object.entries(usdRates)) {
    const perUsd = Number(amount);
    if (!Number.isFinite(perUsd) || perUsd <= 0) continue;
    // RWF per unit = (RWF per USD) / (units per USD)
    table[code.toUpperCase()] = Number((usdRwf / perUsd).toFixed(6));
  }
  table.RWF = 1;
  return table;
}

/**
 * Fetches the latest rates. Never throws: a failed refresh keeps the previous
 * live table (or the corrected fallback), so bookings can still be paid.
 */
export async function refreshExchangeRates(): Promise<void> {
  try {
    const response = await axios.get(RATES_URL, { timeout: FETCH_TIMEOUT_MS });
    const payload = response.data || {};
    if (payload?.result && payload.result !== 'success') {
      throw new Error(`FX feed returned "${payload.result}"`);
    }
    const table = toRwfPerUnit(payload?.rates || {});
    if (!table.RWF || Object.keys(table).length < 2) {
      throw new Error('FX feed returned no usable rates');
    }
    liveRwfPerUnit = table;
    lastRefreshErrorLogged = false;
  } catch (error: any) {
    if (!lastRefreshErrorLogged) {
      console.warn(
        '[FX] Live exchange rates unavailable, using the built-in table:',
        error?.message || error,
      );
      lastRefreshErrorLogged = true;
    }
  }
}

/** Warm the cache at boot and keep it fresh for the life of the process. */
export function startExchangeRateRefresh(): void {
  if (refreshTimer) return;
  void refreshExchangeRates();
  refreshTimer = setInterval(() => {
    void refreshExchangeRates();
  }, REFRESH_INTERVAL_MS);
  (refreshTimer as any).unref?.();
}

/** RWF value of one unit of [currency]. */
export function rwfPerUnit(currency: string): number {
  const code = String(currency || '').toUpperCase();
  if (!code) return 1;
  const override = envOverride(code);
  if (override != null) return override;
  if (code === 'RWF') return 1;
  return (
    liveRwfPerUnit[code] ??
    FALLBACK_RWF_PER_UNIT[code] ??
    1
  );
}

/** Convert an RWF amount to [currency], rounded to the nearest whole unit. */
export function convertFromRwf(amountRwf: number, currency: string): number {
  const rwf = Number(amountRwf) || 0;
  if (!rwf) return 0;
  const rate = rwfPerUnit(currency);
  return Math.max(1, Math.round(rwf / rate));
}

/** Every rate the app may need, as { CURRENCY: rwfPerUnit }. */
export function fxTable(): Record<string, number> {
  const codes = new Set([
    ...Object.keys(FALLBACK_RWF_PER_UNIT),
    ...Object.keys(liveRwfPerUnit),
  ]);
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('FX_RWF_PER_')) {
      codes.add(key.slice('FX_RWF_PER_'.length).toUpperCase());
    }
  }
  return Object.fromEntries([...codes].map((code) => [code, rwfPerUnit(code)]));
}
