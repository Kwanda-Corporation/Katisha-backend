/**
 * Country / provider catalogue for pawaPay payments.
 *
 * The live list comes from pawaPay's `GET /v2/active-conf` (see
 * `PaymentOptionsService`), which reflects exactly the countries, providers and
 * currencies enabled on the merchant account. This module holds the shared
 * shapes, the country-code/phone helpers and a static fallback used when the
 * pawaPay API cannot be reached (offline dev, sandbox outage).
 */

export interface PaymentProviderOption {
  /** pawaPay provider code used in the deposit call (e.g. MTN_MOMO_RWA). */
  provider: string;
  /** Customer-facing brand name. */
  name: string;
  /** Brand logo URL supplied by pawaPay (may be empty in the fallback). */
  logo?: string;
  /** Internal family used by pricing/analytics (mom, airtel, mpesa, orange…). */
  method: string;
  currency: string;
  /** Amount limits in the provider currency. */
  minAmount?: number;
  maxAmount?: number;
  /** Decimals accepted in the amount (0 or 2). */
  decimals?: number;
  /** pawaPay operation status: OPERATIONAL | DELAYED | CLOSED. */
  status?: string;
}

export interface PaymentCountryOption {
  /** ISO 3166-1 alpha-3 (e.g. RWA). */
  code: string;
  /** ISO 3166-1 alpha-2 (e.g. RW), used for flags / app detection. */
  iso2: string;
  name: string;
  /** International calling prefix without '+', e.g. '250'. */
  prefix: string;
  /** Local payment currency for the country's providers. */
  currency: string;
  providers: PaymentProviderOption[];
}

/** ISO2 → ISO3 for the countries pawaPay covers. */
const ISO2_TO_ISO3: Record<string, string> = {
  RW: 'RWA',
  UG: 'UGA',
  KE: 'KEN',
  TZ: 'TZA',
  ZM: 'ZMB',
  CM: 'CMR',
  CG: 'COG',
  CI: 'CIV',
  SN: 'SEN',
  CD: 'COD',
  BJ: 'BEN',
  TG: 'TGO',
  GH: 'GHA',
  NG: 'NGA',
  MW: 'MWI',
  MZ: 'MOZ',
  SL: 'SLE',
  LR: 'LBR',
  GM: 'GMB',
  BF: 'BFA',
  ML: 'MLI',
  ET: 'ETH',
  LS: 'LSO',
  BI: 'BDI',
  MG: 'MDG',
  TD: 'TCD',
  GA: 'GAB',
  SS: 'SSD',
  ZW: 'ZWE',
  ZA: 'ZAF',
};

const ISO3_TO_ISO2: Record<string, string> = Object.fromEntries(
  Object.entries(ISO2_TO_ISO3).map(([iso2, iso3]) => [iso3, iso2]),
);

/**
 * Currency conversion lives in `ExchangeRateService` so the rates used to
 * charge a booking and the rates advertised to the app always come from the
 * same (live, corrected) table. Re-exported here for existing importers.
 */
export {
  convertFromRwf,
  fxTable,
  refreshExchangeRates,
  rwfPerUnit,
  startExchangeRateRefresh,
} from '../services/ExchangeRateService';

export function iso2For(code: string): string {
  const iso3 = normalizeCountryCode(code);
  return ISO3_TO_ISO2[iso3] || '';
}

/** Accepts 'RW', 'rwa', 'RWA' and returns the ISO3 code. */
export function normalizeCountryCode(input?: string | null): string {
  const raw = String(input || '').trim().toUpperCase();
  if (!raw) return '';
  if (raw.length === 2) return ISO2_TO_ISO3[raw] || raw;
  return raw;
}

/** Local phone number normalised to international format (no '+'). */
export function normalizePhoneForCountry(
  phone: string,
  prefix: string,
): string {
  const raw = String(phone || '').trim();
  let digits = raw.replace(/\D/g, '');
  if (!digits) return '';
  // A number sent with an explicit international prefix (e.g. `+39 335...`
  // from the web/Flutter country picker) already carries its country code.
  // Never prepend the fallback/selected-country prefix to it, otherwise a
  // non-Rwandan cash booking gets mangled into `25039...`.
  if (raw.startsWith('+')) return digits;
  if (digits.startsWith('00')) return digits.slice(2);
  if (digits.startsWith(prefix)) return digits;
  if (digits.startsWith('0')) digits = digits.slice(1);
  return `${prefix}${digits}`;
}

/** Calling prefix (no '+') for a country when it is in the payment catalogue. */
export function dialPrefixForCountry(code: string): string {
  const target = normalizeCountryCode(code);
  if (!target) return '';
  return FALLBACK_COUNTRIES.find((country) => country.code === target)?.prefix || '';
}

/** Guess the country from an international phone number's prefix. */
export function countryFromPhone(
  phone?: string | null,
): string {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  const knownPrefixes: Record<string, string> = {
    '250': 'RWA',
    '254': 'KEN',
    '256': 'UGA',
    '255': 'TZA',
    '260': 'ZMB',
    '237': 'CMR',
    '242': 'COG',
    '225': 'CIV',
    '221': 'SEN',
    '243': 'COD',
    '229': 'BEN',
    '228': 'TGO',
    '233': 'GHA',
    '234': 'NGA',
    '265': 'MWI',
    '258': 'MOZ',
    '232': 'SLE',
    '231': 'LBR',
    '220': 'GMB',
    '226': 'BFA',
    '223': 'MLI',
    '251': 'ETH',
    '266': 'LSO',
    '257': 'BDI',
    '261': 'MDG',
  };
  for (const [prefix, iso3] of Object.entries(knownPrefixes)) {
    if (digits.startsWith(prefix)) return iso3;
  }
  return '';
}

/** Guess the country from an Accept-Language header (e.g. en-KE). */
export function countryFromLocale(locale?: string | null): string {
  const raw = String(locale || '');
  const match = /[-_]([A-Za-z]{2})\b/.exec(raw);
  if (!match) return '';
  return normalizeCountryCode(match[1]);
}

/** Brand family for a pawaPay provider code (mom, airtel, mpesa, orange…). */
export function methodForProvider(provider: string): string {
  const code = String(provider || '').toUpperCase();
  if (code.startsWith('MTN')) return 'mom';
  if (code.startsWith('AIRTEL') || code.startsWith('AIRTELTIGO')) return 'airtel';
  if (code.includes('MPESA')) return 'mpesa';
  if (code.startsWith('ORANGE')) return 'orange';
  if (code.startsWith('MOOV')) return 'moov';
  if (code.startsWith('VODACOM')) return 'vodacom';
  if (code.startsWith('TIGO')) return 'tigo';
  if (code.startsWith('HALOTEL')) return 'halotel';
  if (code.startsWith('ZAMTEL')) return 'zamtel';
  if (code.startsWith('TNM')) return 'tnm';
  if (code.startsWith('VODAFONE')) return 'vodafone';
  if (code.startsWith('AFRIMONEY')) return 'afrimoney';
  if (code.startsWith('LONESTAR')) return 'lonestar';
  if (code.startsWith('FREE')) return 'free';
  if (code.startsWith('WAVE')) return 'wave';
  if (code.startsWith('MOVITEL')) return 'movitel';
  return code.split('_')[0].toLowerCase();
}

/**
 * Offline fallback catalogue. Kept in sync with the providers Katisha uses most;
 * the live pawaPay active configuration always takes precedence at runtime.
 */
export const FALLBACK_COUNTRIES: PaymentCountryOption[] = [
  {
    code: 'RWA',
    iso2: 'RW',
    name: 'Rwanda',
    prefix: '250',
    currency: 'RWF',
    providers: [
      { provider: 'MTN_MOMO_RWA', name: 'MTN MoMo', method: 'mom', currency: 'RWF' },
      { provider: 'AIRTEL_RWA', name: 'Airtel Money', method: 'airtel', currency: 'RWF' },
    ],
  },
  {
    code: 'UGA',
    iso2: 'UG',
    name: 'Uganda',
    prefix: '256',
    currency: 'UGX',
    providers: [
      { provider: 'MTN_MOMO_UGA', name: 'MTN MoMo', method: 'mom', currency: 'UGX' },
      { provider: 'AIRTEL_UGA', name: 'Airtel Money', method: 'airtel', currency: 'UGX' },
    ],
  },
  {
    code: 'KEN',
    iso2: 'KE',
    name: 'Kenya',
    prefix: '254',
    currency: 'KES',
    providers: [
      { provider: 'MPESA_KEN', name: 'M-PESA', method: 'mpesa', currency: 'KES' },
    ],
  },
  {
    code: 'TZA',
    iso2: 'TZ',
    name: 'Tanzania',
    prefix: '255',
    currency: 'TZS',
    providers: [
      { provider: 'MTN_MOMO_TZA', name: 'MTN MoMo', method: 'mom', currency: 'TZS' },
      { provider: 'AIRTEL_TZA', name: 'Airtel Money', method: 'airtel', currency: 'TZS' },
      { provider: 'TIGO_TZA', name: 'Mixx by Yas', method: 'tigo', currency: 'TZS' },
      { provider: 'HALOTEL_TZA', name: 'Halotel', method: 'halotel', currency: 'TZS' },
    ],
  },
  {
    code: 'ZMB',
    iso2: 'ZM',
    name: 'Zambia',
    prefix: '260',
    currency: 'ZMW',
    providers: [
      { provider: 'MTN_MOMO_ZMB', name: 'MTN MoMo', method: 'mom', currency: 'ZMW' },
      { provider: 'AIRTEL_ZMB', name: 'Airtel Money', method: 'airtel', currency: 'ZMW' },
      { provider: 'ZAMTEL_ZMB', name: 'Zamtel', method: 'zamtel', currency: 'ZMW' },
    ],
  },
  {
    code: 'CMR',
    iso2: 'CM',
    name: 'Cameroon',
    prefix: '237',
    currency: 'XAF',
    providers: [
      { provider: 'MTN_MOMO_CMR', name: 'MTN MoMo', method: 'mom', currency: 'XAF' },
      { provider: 'ORANGE_CMR', name: 'Orange Money', method: 'orange', currency: 'XAF' },
    ],
  },
  {
    code: 'CIV',
    iso2: 'CI',
    name: "Côte d'Ivoire",
    prefix: '225',
    currency: 'XOF',
    providers: [
      { provider: 'MTN_MOMO_CIV', name: 'MTN MoMo', method: 'mom', currency: 'XOF' },
      { provider: 'ORANGE_CIV', name: 'Orange Money', method: 'orange', currency: 'XOF' },
      { provider: 'MOOV_CIV', name: 'Moov Money', method: 'moov', currency: 'XOF' },
      { provider: 'WAVE_CIV', name: 'Wave', method: 'wave', currency: 'XOF' },
    ],
  },
  {
    code: 'SEN',
    iso2: 'SN',
    name: 'Senegal',
    prefix: '221',
    currency: 'XOF',
    providers: [
      { provider: 'ORANGE_SEN', name: 'Orange Money', method: 'orange', currency: 'XOF' },
      { provider: 'FREE_SEN', name: 'Free Money', method: 'free', currency: 'XOF' },
      { provider: 'WAVE_SEN', name: 'Wave', method: 'wave', currency: 'XOF' },
    ],
  },
  {
    code: 'COD',
    iso2: 'CD',
    name: 'DR Congo',
    prefix: '243',
    currency: 'CDF',
    providers: [
      { provider: 'VODACOM_MPESA_COD', name: 'Vodacom M-PESA', method: 'vodacom', currency: 'CDF' },
      { provider: 'AIRTEL_COD', name: 'Airtel Money', method: 'airtel', currency: 'CDF' },
      { provider: 'ORANGE_COD', name: 'Orange Money', method: 'orange', currency: 'CDF' },
    ],
  },
  {
    code: 'BEN',
    iso2: 'BJ',
    name: 'Benin',
    prefix: '229',
    currency: 'XOF',
    providers: [
      { provider: 'MTN_MOMO_BEN', name: 'MTN MoMo', method: 'mom', currency: 'XOF' },
      { provider: 'MOOV_BEN', name: 'Moov Money', method: 'moov', currency: 'XOF' },
    ],
  },
  {
    code: 'TGO',
    iso2: 'TG',
    name: 'Togo',
    prefix: '228',
    currency: 'XOF',
    providers: [
      { provider: 'MOOV_TGO', name: 'Moov Money', method: 'moov', currency: 'XOF' },
    ],
  },
  {
    code: 'GHA',
    iso2: 'GH',
    name: 'Ghana',
    prefix: '233',
    currency: 'GHS',
    providers: [
      { provider: 'MTN_MOMO_GHA', name: 'MTN MoMo', method: 'mom', currency: 'GHS' },
      { provider: 'VODAFONE_GHA', name: 'Telecel Cash', method: 'vodafone', currency: 'GHS' },
      { provider: 'AIRTELTIGO_GHA', name: 'AirtelTigo', method: 'airtel', currency: 'GHS' },
    ],
  },
  {
    code: 'NGA',
    iso2: 'NG',
    name: 'Nigeria',
    prefix: '234',
    currency: 'NGN',
    providers: [
      { provider: 'MTN_MOMO_NGA', name: 'MTN MoMo', method: 'mom', currency: 'NGN' },
      { provider: 'AIRTEL_NGA', name: 'Airtel Money', method: 'airtel', currency: 'NGN' },
    ],
  },
  {
    code: 'MWI',
    iso2: 'MW',
    name: 'Malawi',
    prefix: '265',
    currency: 'MWK',
    providers: [
      { provider: 'AIRTEL_MWI', name: 'Airtel Money', method: 'airtel', currency: 'MWK' },
      { provider: 'TNM_MWI', name: 'TNM Mpamba', method: 'tnm', currency: 'MWK' },
    ],
  },
];
