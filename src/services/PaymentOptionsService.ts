import axios from 'axios';
import { env } from '../config/env';
import {
  FALLBACK_COUNTRIES,
  iso2For,
  methodForProvider,
  normalizeCountryCode,
  type PaymentCountryOption,
  type PaymentProviderOption,
} from '../utils/paymentLocations';

/**
 * Payment options advertised to the app.
 *
 * pawaPay's `GET /v2/active-conf` returns exactly the countries, providers and
 * currencies enabled on the Katisha account, including logos, calling prefixes
 * and deposit limits. We cache that response briefly so the payment sheet opens
 * instantly without hitting pawaPay on every tap, and fall back to the curated
 * local catalogue when the API is unreachable (offline dev, sandbox outage).
 */

const CACHE_TTL_MS = 10 * 60 * 1000;
const FALLBACK_TTL_MS = 60 * 1000;
/** Proactive refresh cadence, so the cache is never the thing a user waits on. */
const REFRESH_INTERVAL_MS = 8 * 60 * 1000;
/** pawaPay call budget. A slow call must not hold up the payment sheet. */
const FETCH_TIMEOUT_MS = 5000;
/** How long a cold process may block a request before serving the fallback. */
const COLD_START_BUDGET_MS = 2500;

type Cached = { countries: PaymentCountryOption[]; at: number; live: boolean };

let cache: Cached | null = null;
let inFlight: Promise<PaymentCountryOption[]> | null = null;
let refreshTimer: ReturnType<typeof setInterval> | null = null;

function getBaseUrl(): string {
  return env.paymentEnv === 'production'
    ? env.pawapay.productionBaseUrl
    : env.pawapay.sandboxBaseUrl;
}

function getToken(): string {
  return env.paymentEnv === 'production'
    ? env.pawapay.productionToken
    : env.pawapay.sandboxToken;
}

/** The DEPOSIT configuration inside a currency's operationTypes. */
function depositOperation(operationTypes: any): any | null {
  if (!operationTypes) return null;
  if (Array.isArray(operationTypes)) {
    for (const entry of operationTypes) {
      if (entry && typeof entry === 'object' && entry.DEPOSIT) return entry.DEPOSIT;
    }
    return null;
  }
  return operationTypes.DEPOSIT || null;
}

function toNumber(value: unknown): number | undefined {
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function normalizeCountries(raw: any): PaymentCountryOption[] {
  const countries: PaymentCountryOption[] = [];
  for (const country of Array.isArray(raw) ? raw : []) {
    const code = normalizeCountryCode(country?.country);
    if (!code) continue;

    const providers: PaymentProviderOption[] = [];
    for (const provider of Array.isArray(country?.providers) ? country.providers : []) {
      if (!provider?.provider) continue;
      const currencies = Array.isArray(provider.currencies) ? provider.currencies : [];
      for (const currency of currencies) {
        if (!currency?.currency) continue;
        const deposit = depositOperation(currency.operationTypes);
        if (!deposit) continue;
        const status = String(deposit.status || 'OPERATIONAL').toUpperCase();
        if (status === 'CLOSED') continue;
        providers.push({
          provider: String(provider.provider),
          name: String(provider.displayName || provider.provider),
          logo: provider.logo ? String(provider.logo) : undefined,
          method: methodForProvider(String(provider.provider)),
          currency: String(currency.currency).toUpperCase(),
          minAmount: toNumber(deposit.minAmount),
          maxAmount: toNumber(deposit.maxAmount),
          decimals: String(deposit.decimalsInAmount || '').toUpperCase() === 'TWO_PLACES' ? 2 : 0,
          status,
        });
        // One entry per provider is enough for the selection UI; the first
        // deposit currency is the provider's primary currency.
        break;
      }
    }

    if (providers.length === 0) continue;

    countries.push({
      code,
      // pawaPay only sends the ISO3 code; derive ISO2 for flags / app matching.
      iso2: iso2For(code),
      name: String(country?.displayName?.en || country?.displayName?.fr || code),
      prefix: String(country?.prefix || '').replace(/\D/g, ''),
      currency: providers[0].currency,
      providers,
    });
  }

  countries.sort((a, b) => a.name.localeCompare(b.name));
  return countries;
}

async function fetchLive(): Promise<PaymentCountryOption[]> {
  const token = getToken();
  if (!token) throw new Error('pawaPay token is not configured');

  const response = await axios.get(`${getBaseUrl()}/v2/active-conf`, {
    headers: { Authorization: `Bearer ${token}` },
    timeout: FETCH_TIMEOUT_MS,
  });
  const countries = normalizeCountries(response.data?.countries);
  if (countries.length === 0) throw new Error('pawaPay returned no active countries');
  return countries;
}

/**
 * Single-flight refresh. Never throws: on failure the last good catalogue is
 * kept (a stale live list beats the curated fallback) and retried after a
 * minute instead of ten.
 */
function refresh(): Promise<PaymentCountryOption[]> {
  if (!inFlight) {
    inFlight = (async () => {
      try {
        const countries = await fetchLive();
        cache = { countries, at: Date.now(), live: true };
        return countries;
      } catch (error: any) {
        console.warn(
          '[PaymentOptions] Live pawaPay configuration unavailable, keeping the last known catalogue:',
          error?.message || error,
        );
        cache = {
          countries: cache?.countries?.length ? cache.countries : FALLBACK_COUNTRIES,
          at: Date.now(),
          live: false,
        };
        return cache.countries;
      } finally {
        inFlight = null;
      }
    })();
  }
  return inFlight;
}

/**
 * Countries + providers currently available for deposits.
 *
 * Stale-while-revalidate: once anything is cached the answer is returned
 * synchronously and pawaPay is refreshed in the background, so a request never
 * waits on the external API. Only a cold process can block, and only for
 * [COLD_START_BUDGET_MS].
 */
export function getPaymentCountries(): Promise<PaymentCountryOption[]> {
  if (cache) {
    const ttl = cache.live ? CACHE_TTL_MS : FALLBACK_TTL_MS;
    if (Date.now() - cache.at >= ttl) {
      // Serve what we have; the refresh lands for the next visitor.
      void refresh();
    }
    return Promise.resolve(cache.countries);
  }

  const budget = new Promise<PaymentCountryOption[]>((resolve) => {
    const timer = setTimeout(() => resolve(FALLBACK_COUNTRIES), COLD_START_BUDGET_MS);
    // Do not keep the process alive for a timeout that is about to be moot.
    (timer as any).unref?.();
  });
  return Promise.race([refresh(), budget]);
}

/**
 * Keeps the catalogue warm for the life of the process: warm once at boot and
 * refresh on a timer, so no request ever hits a cold cache.
 */
export function startPaymentOptionsRefresh(): void {
  if (refreshTimer) return;
  void refresh();
  refreshTimer = setInterval(() => {
    void refresh();
  }, REFRESH_INTERVAL_MS);
  (refreshTimer as any).unref?.();
}

/** The active configuration for one country, or null when not supported. */
export async function getCountryPaymentOption(
  code: string,
): Promise<PaymentCountryOption | null> {
  const target = normalizeCountryCode(code);
  if (!target) return null;
  const countries = await getPaymentCountries();
  return countries.find((country) => country.code === target) || null;
}

/** Validates a provider code against the country's active providers. */
export async function findProviderOption(
  countryCode: string,
  providerCode: string,
): Promise<{ country: PaymentCountryOption; provider: PaymentProviderOption } | null> {
  const country = await getCountryPaymentOption(countryCode);
  if (!country) return null;
  const wanted = String(providerCode || '').toUpperCase();
  const provider = country.providers.find(
    (option) => option.provider.toUpperCase() === wanted,
  );
  return provider ? { country, provider } : null;
}

/**
 * Finds the active provider for a brand family (e.g. `mom` / `airtel`).
 * Used when the network is derived from the passenger's phone number instead of
 * an explicit provider picked in the client.
 */
export async function findProviderByMethod(
  countryCode: string,
  method: string,
): Promise<{ country: PaymentCountryOption; provider: PaymentProviderOption } | null> {
  const country = await getCountryPaymentOption(countryCode);
  if (!country) return null;
  const wanted = String(method || '').trim().toLowerCase();
  const provider = country.providers.find(
    (option) => String(option.method || '').toLowerCase() === wanted,
  );
  return provider ? { country, provider } : null;
}
