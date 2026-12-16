/**
 * Katisha travel-requirements reference data.
 *
 * Compiled from the "KATISHA - TRAVEL REQUIREMENTS REFERENCE" dated 16 Dec 2026.
 * Rules, fees and exemption lists change often: anything uncertain is flagged
 * with `verify: true` and surfaced to the traveller/admin as [VERIFY].
 */

export type NationalityGroup = 'R' | 'EAC' | 'SADC' | 'AF' | 'INT';
export type VisaNeeded = 'No' | 'Yes' | 'Free';
export type YellowFever = 'Required' | 'Recommended';

export const DISCLAIMER =
  'Requirements can change. Confirm on the official immigration website before you travel. Katisha is not responsible for entry refusals.';

export const REFERENCE_REVIEWED_AT = '2026-12-16';

export const DEFAULT_PASSPORT = 'Valid for at least 6 months from the date of entry, with at least 2 blank pages.';

export const DEFAULT_ALSO_CARRY = [
  'Return or onward ticket',
  'Proof of accommodation',
  'Proof of funds',
  'Printed copy of any e-visa or eTA',
  'Passport photo',
];

/**
 * General yellow-fever advice shown alongside every destination. The per-rule
 * value (Required / Recommended) is the headline; this expands on it.
 */
export const YELLOW_FEVER_ADVICE =
  'Several countries on this route (Uganda, DR Congo, Tanzania, Kenya) are yellow fever risk areas. Carry your WHO yellow card. Fees are in US dollars and are usually non-refundable — bring clean USD notes where cash is needed (Tanzania asks for $50 or $100 notes).';

export interface GroupInfo {
  code: NationalityGroup;
  label: string;
  description: string;
}

export const NATIONALITY_GROUPS: GroupInfo[] = [
  {
    code: 'R',
    label: 'Rwandan citizens',
    description: 'For Rwandan nationals.',
  },
  {
    code: 'EAC',
    label: 'East African (EAC) citizens',
    description: 'Burundi, DR Congo, Kenya, South Sudan, Tanzania, Uganda and Somalia.',
  },
  {
    code: 'SADC',
    label: 'SADC / Southern African citizens',
    description: 'Angola, Botswana, Comoros, DR Congo, Eswatini, Lesotho, Madagascar, Malawi, Mauritius, Mozambique, Namibia, Seychelles, South Africa, Tanzania, Zambia and Zimbabwe.',
  },
  {
    code: 'AF',
    label: 'Other African citizens',
    description: 'West, North and other African nationalities not covered by the EAC or SADC.',
  },
  {
    code: 'INT',
    label: 'Non-African (international) citizens',
    description: 'Europe, North America, Latin America, Asia, the Middle East and Oceania.',
  },
];

/** Destination countries served by Katisha, in a stable display order. */
export interface DestinationInfo {
  code: string;
  name: string;
  flag: string;
  officialUrl: string;
}

export function flagFor(code: string): string {
  const cc = String(code || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) return '🏳️';
  return String.fromCodePoint(...[...cc].map((ch) => 0x1f1e6 + ch.charCodeAt(0) - 65));
}

export const DESTINATIONS: DestinationInfo[] = [
  { code: 'RW', name: 'Rwanda', flag: flagFor('RW'), officialUrl: 'https://www.migration.gov.rw/' },
  { code: 'UG', name: 'Uganda', flag: flagFor('UG'), officialUrl: 'https://visas.immigration.go.ug/' },
  { code: 'KE', name: 'Kenya', flag: flagFor('KE'), officialUrl: 'https://etakenya.go.ke/' },
  { code: 'TZ', name: 'Tanzania', flag: flagFor('TZ'), officialUrl: 'https://visa.immigration.go.tz/' },
  { code: 'CD', name: 'DR Congo', flag: flagFor('CD'), officialUrl: 'https://evisa.gouv.cd/' },
  { code: 'ZM', name: 'Zambia', flag: flagFor('ZM'), officialUrl: 'https://eservices.zambiaimmigration.gov.zm/' },
  { code: 'MW', name: 'Malawi', flag: flagFor('MW'), officialUrl: 'https://evisa.gov.mw/' },
  { code: 'ZW', name: 'Zimbabwe', flag: flagFor('ZW'), officialUrl: 'https://evisa.gov.zw/' },
  { code: 'MZ', name: 'Mozambique', flag: flagFor('MZ'), officialUrl: 'https://evisa.gov.mz/' },
  { code: 'ZA', name: 'South Africa', flag: flagFor('ZA'), officialUrl: 'https://www.dha.gov.za/' },
];

export function destinationByCode(code?: string | null): DestinationInfo | undefined {
  const cc = String(code || '').trim().toUpperCase();
  return DESTINATIONS.find((d) => d.code === cc);
}

/** Map route.countries country names (and common variants) to ISO2. */
const COUNTRY_NAME_TO_CODE: Record<string, string> = {
  rwanda: 'RW',
  uganda: 'UG',
  kenya: 'KE',
  tanzania: 'TZ',
  'dr congo': 'CD',
  drc: 'CD',
  'd r congo': 'CD',
  'democratic republic of congo': 'CD',
  'democratic republic of the congo': 'CD',
  'congo drc': 'CD',
  'congo (drc)': 'CD',
  'congo-kinshasa': 'CD',
  zambia: 'ZM',
  malawi: 'MW',
  zimbabwe: 'ZW',
  mozambique: 'MZ',
  'south africa': 'ZA',
};

/** Fallback city → destination country for records without route.countries. */
const CITY_TO_COUNTRY: Record<string, string> = {
  // Rwanda
  kigali: 'RW', huye: 'RW', musanze: 'RW', rubavu: 'RW', rusizi: 'RW', nyagatare: 'RW',
  muhanga: 'RW', nyanza: 'RW', rwamagana: 'RW', kayonza: 'RW', gicumbi: 'RW', karongi: 'RW',
  // Uganda
  kampala: 'UG', entebbe: 'UG', jinja: 'UG', mbarara: 'UG', ntugamo: 'UG', busia: 'UG',
  // Kenya
  nairobi: 'KE', mombasa: 'KE', kisumu: 'KE', nakuru: 'KE', eldoret: 'KE',
  // Tanzania
  arusha: 'TZ', 'dar es salaam': 'TZ', dodoma: 'TZ', iringa: 'TZ', kabanga: 'TZ', kahama: 'TZ',
  kigoma: 'TZ', manyoni: 'TZ', mbeya: 'TZ', morogoro: 'TZ', moshi: 'TZ', mwanza: 'TZ',
  nzega: 'TZ', shinyanga: 'TZ', singida: 'TZ', sumbawanga: 'TZ', tabora: 'TZ', tunduma: 'TZ',
  bukoba: 'TZ',
  // DR Congo
  lubumbashi: 'CD', kasumbalesa: 'CD', goma: 'CD', bukavu: 'CD', kinshasa: 'CD',
  // Zambia
  lusaka: 'ZM', mutambashwala: 'ZM', ndola: 'ZM', kitwe: 'ZM', livingstone: 'ZM',
  // Malawi
  lilongwe: 'MW', blantyre: 'MW', mzuzu: 'MW', 'kasumuru border': 'MW', kasumulu: 'MW',
  // Zimbabwe
  harare: 'ZW', bulawayo: 'ZW', mutare: 'ZW', victoria: 'ZW',
  // Mozambique
  nampula: 'MZ', maputo: 'MZ', beira: 'MZ', 'cabo delgado': 'MZ',
  // South Africa
  johannesburg: 'ZA', 'cape town': 'ZA', durban: 'ZA', pretoria: 'ZA',
};

export function codeForCountryName(name?: string | null): string | null {
  const raw = String(name || '').trim();
  if (!raw) return null;
  const upper = raw.toUpperCase();
  if (DESTINATIONS.some((d) => d.code === upper)) return upper;
  const key = raw.toLowerCase().replace(/\s+/g, ' ').replace(/[._]/g, ' ').trim();
  return COUNTRY_NAME_TO_CODE[key] || null;
}

export function codeForCity(city?: string | null): string | null {
  const raw = String(city || '').trim().toLowerCase();
  if (!raw) return null;
  if (CITY_TO_COUNTRY[raw]) return CITY_TO_COUNTRY[raw];
  // Also allow values like "Nairobi, Kenya"
  const first = raw.split(',')[0].trim();
  return CITY_TO_COUNTRY[first] || null;
}

/**
 * Resolve the destination country for a booking from the route's `countries`
 * array (last entry is the destination country) or, as a fallback, from the
 * destination city name.
 */
export function resolveDestinationCountry(
  countries: unknown,
  destination?: string | null,
): { code: string; name: string } | null {
  const list = Array.isArray(countries)
    ? countries.map((c) => String(c || '').trim()).filter(Boolean)
    : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const code = codeForCountryName(list[i]);
    if (code) {
      const dest = destinationByCode(code);
      if (dest) return { code: dest.code, name: dest.name };
    }
  }
  const cityCode = codeForCity(destination);
  const dest = destinationByCode(cityCode);
  return dest ? { code: dest.code, name: dest.name } : null;
}

/* -------------------------------------------------------------------------- */
/* Nationalities                                                              */
/* -------------------------------------------------------------------------- */

type RawCountry = [code: string, name: string, continent: 'Africa' | 'Europe' | 'Americas' | 'Asia' | 'Oceania'];

const RAW_COUNTRIES: RawCountry[] = [
  // Africa
  ['DZ', 'Algeria', 'Africa'], ['AO', 'Angola', 'Africa'], ['BJ', 'Benin', 'Africa'],
  ['BW', 'Botswana', 'Africa'], ['BF', 'Burkina Faso', 'Africa'], ['BI', 'Burundi', 'Africa'],
  ['CV', 'Cabo Verde', 'Africa'], ['CM', 'Cameroon', 'Africa'], ['CF', 'Central African Republic', 'Africa'],
  ['TD', 'Chad', 'Africa'], ['KM', 'Comoros', 'Africa'], ['CG', 'Congo (Republic)', 'Africa'],
  ['CD', 'DR Congo', 'Africa'], ['DJ', 'Djibouti', 'Africa'], ['EG', 'Egypt', 'Africa'],
  ['GQ', 'Equatorial Guinea', 'Africa'], ['ER', 'Eritrea', 'Africa'], ['SZ', 'Eswatini', 'Africa'],
  ['ET', 'Ethiopia', 'Africa'], ['GA', 'Gabon', 'Africa'], ['GM', 'Gambia', 'Africa'],
  ['GH', 'Ghana', 'Africa'], ['GN', 'Guinea', 'Africa'], ['GW', 'Guinea-Bissau', 'Africa'],
  ['CI', "Côte d'Ivoire", 'Africa'], ['KE', 'Kenya', 'Africa'], ['LS', 'Lesotho', 'Africa'],
  ['LR', 'Liberia', 'Africa'], ['LY', 'Libya', 'Africa'], ['MG', 'Madagascar', 'Africa'],
  ['MW', 'Malawi', 'Africa'], ['ML', 'Mali', 'Africa'], ['MR', 'Mauritania', 'Africa'],
  ['MU', 'Mauritius', 'Africa'], ['MA', 'Morocco', 'Africa'], ['MZ', 'Mozambique', 'Africa'],
  ['NA', 'Namibia', 'Africa'], ['NE', 'Niger', 'Africa'], ['NG', 'Nigeria', 'Africa'],
  ['RW', 'Rwanda', 'Africa'], ['ST', 'Sao Tome and Principe', 'Africa'], ['SN', 'Senegal', 'Africa'],
  ['SC', 'Seychelles', 'Africa'], ['SL', 'Sierra Leone', 'Africa'], ['SO', 'Somalia', 'Africa'],
  ['ZA', 'South Africa', 'Africa'], ['SS', 'South Sudan', 'Africa'], ['SD', 'Sudan', 'Africa'],
  ['TZ', 'Tanzania', 'Africa'], ['TG', 'Togo', 'Africa'], ['TN', 'Tunisia', 'Africa'],
  ['UG', 'Uganda', 'Africa'], ['EH', 'Western Sahara', 'Africa'], ['ZM', 'Zambia', 'Africa'],
  ['ZW', 'Zimbabwe', 'Africa'],
  // Europe
  ['AL', 'Albania', 'Europe'], ['AD', 'Andorra', 'Europe'], ['AT', 'Austria', 'Europe'],
  ['BY', 'Belarus', 'Europe'], ['BE', 'Belgium', 'Europe'], ['BA', 'Bosnia and Herzegovina', 'Europe'],
  ['BG', 'Bulgaria', 'Europe'], ['HR', 'Croatia', 'Europe'], ['CY', 'Cyprus', 'Europe'],
  ['CZ', 'Czechia', 'Europe'], ['DK', 'Denmark', 'Europe'], ['EE', 'Estonia', 'Europe'],
  ['FI', 'Finland', 'Europe'], ['FR', 'France', 'Europe'], ['DE', 'Germany', 'Europe'],
  ['GR', 'Greece', 'Europe'], ['HU', 'Hungary', 'Europe'], ['IS', 'Iceland', 'Europe'],
  ['IE', 'Ireland', 'Europe'], ['IT', 'Italy', 'Europe'], ['XK', 'Kosovo', 'Europe'],
  ['LV', 'Latvia', 'Europe'], ['LI', 'Liechtenstein', 'Europe'], ['LT', 'Lithuania', 'Europe'],
  ['LU', 'Luxembourg', 'Europe'], ['MT', 'Malta', 'Europe'], ['MD', 'Moldova', 'Europe'],
  ['MC', 'Monaco', 'Europe'], ['ME', 'Montenegro', 'Europe'], ['NL', 'Netherlands', 'Europe'],
  ['MK', 'North Macedonia', 'Europe'], ['NO', 'Norway', 'Europe'], ['PL', 'Poland', 'Europe'],
  ['PT', 'Portugal', 'Europe'], ['RO', 'Romania', 'Europe'], ['RU', 'Russia', 'Europe'],
  ['SM', 'San Marino', 'Europe'], ['RS', 'Serbia', 'Europe'], ['SK', 'Slovakia', 'Europe'],
  ['SI', 'Slovenia', 'Europe'], ['ES', 'Spain', 'Europe'], ['SE', 'Sweden', 'Europe'],
  ['CH', 'Switzerland', 'Europe'], ['UA', 'Ukraine', 'Europe'], ['GB', 'United Kingdom', 'Europe'],
  ['VA', 'Vatican City', 'Europe'],
  // Americas
  ['AG', 'Antigua and Barbuda', 'Americas'], ['AR', 'Argentina', 'Americas'], ['BS', 'Bahamas', 'Americas'],
  ['BB', 'Barbados', 'Americas'], ['BZ', 'Belize', 'Americas'], ['BO', 'Bolivia', 'Americas'],
  ['BR', 'Brazil', 'Americas'], ['CA', 'Canada', 'Americas'], ['CL', 'Chile', 'Americas'],
  ['CO', 'Colombia', 'Americas'], ['CR', 'Costa Rica', 'Americas'], ['CU', 'Cuba', 'Americas'],
  ['DM', 'Dominica', 'Americas'], ['DO', 'Dominican Republic', 'Americas'], ['EC', 'Ecuador', 'Americas'],
  ['SV', 'El Salvador', 'Americas'], ['GD', 'Grenada', 'Americas'], ['GT', 'Guatemala', 'Americas'],
  ['GY', 'Guyana', 'Americas'], ['HT', 'Haiti', 'Americas'], ['HN', 'Honduras', 'Americas'],
  ['JM', 'Jamaica', 'Americas'], ['MX', 'Mexico', 'Americas'], ['NI', 'Nicaragua', 'Americas'],
  ['PA', 'Panama', 'Americas'], ['PY', 'Paraguay', 'Americas'], ['PE', 'Peru', 'Americas'],
  ['KN', 'Saint Kitts and Nevis', 'Americas'], ['LC', 'Saint Lucia', 'Americas'],
  ['VC', 'Saint Vincent and the Grenadines', 'Americas'], ['SR', 'Suriname', 'Americas'],
  ['TT', 'Trinidad and Tobago', 'Americas'], ['US', 'United States', 'Americas'],
  ['UY', 'Uruguay', 'Americas'], ['VE', 'Venezuela', 'Americas'],
  // Asia
  ['AF', 'Afghanistan', 'Asia'], ['AM', 'Armenia', 'Asia'], ['AZ', 'Azerbaijan', 'Asia'],
  ['BH', 'Bahrain', 'Asia'], ['BD', 'Bangladesh', 'Asia'], ['BT', 'Bhutan', 'Asia'],
  ['BN', 'Brunei', 'Asia'], ['KH', 'Cambodia', 'Asia'], ['CN', 'China', 'Asia'],
  ['GE', 'Georgia', 'Asia'], ['IN', 'India', 'Asia'], ['ID', 'Indonesia', 'Asia'],
  ['IR', 'Iran', 'Asia'], ['IQ', 'Iraq', 'Asia'], ['IL', 'Israel', 'Asia'],
  ['JP', 'Japan', 'Asia'], ['JO', 'Jordan', 'Asia'], ['KZ', 'Kazakhstan', 'Asia'],
  ['KW', 'Kuwait', 'Asia'], ['KG', 'Kyrgyzstan', 'Asia'], ['LA', 'Laos', 'Asia'],
  ['LB', 'Lebanon', 'Asia'], ['MY', 'Malaysia', 'Asia'], ['MV', 'Maldives', 'Asia'],
  ['MN', 'Mongolia', 'Asia'], ['MM', 'Myanmar', 'Asia'], ['NP', 'Nepal', 'Asia'],
  ['KP', 'North Korea', 'Asia'], ['OM', 'Oman', 'Asia'], ['PK', 'Pakistan', 'Asia'],
  ['PS', 'Palestine', 'Asia'], ['PH', 'Philippines', 'Asia'], ['QA', 'Qatar', 'Asia'],
  ['SA', 'Saudi Arabia', 'Asia'], ['SG', 'Singapore', 'Asia'], ['KR', 'South Korea', 'Asia'],
  ['LK', 'Sri Lanka', 'Asia'], ['SY', 'Syria', 'Asia'], ['TW', 'Taiwan', 'Asia'],
  ['TJ', 'Tajikistan', 'Asia'], ['TH', 'Thailand', 'Asia'], ['TL', 'Timor-Leste', 'Asia'],
  ['TR', 'Turkey', 'Asia'], ['TM', 'Turkmenistan', 'Asia'], ['AE', 'United Arab Emirates', 'Asia'],
  ['UZ', 'Uzbekistan', 'Asia'], ['VN', 'Vietnam', 'Asia'], ['YE', 'Yemen', 'Asia'],
  // Oceania
  ['AU', 'Australia', 'Oceania'], ['FJ', 'Fiji', 'Oceania'], ['KI', 'Kiribati', 'Oceania'],
  ['MH', 'Marshall Islands', 'Oceania'], ['FM', 'Micronesia', 'Oceania'], ['NR', 'Nauru', 'Oceania'],
  ['NZ', 'New Zealand', 'Oceania'], ['PW', 'Palau', 'Oceania'], ['PG', 'Papua New Guinea', 'Oceania'],
  ['WS', 'Samoa', 'Oceania'], ['SB', 'Solomon Islands', 'Oceania'], ['TO', 'Tonga', 'Oceania'],
  ['TV', 'Tuvalu', 'Oceania'], ['VU', 'Vanuatu', 'Oceania'],
];

const EAC_CODES = new Set(['BI', 'CD', 'KE', 'SS', 'TZ', 'UG', 'SO']);
const SADC_CODES = new Set([
  'AO', 'BW', 'KM', 'CD', 'SZ', 'LS', 'MG', 'MW', 'MU', 'MZ',
  'NA', 'SC', 'ZA', 'TZ', 'ZM', 'ZW',
]);
const AFRICAN_CODES = new Set(
  RAW_COUNTRIES.filter(([, , continent]) => continent === 'Africa').map(([code]) => code),
);

/**
 * Groups for a nationality. A person may be in more than one group (e.g.
 * Tanzania = EAC + SADC, DR Congo = EAC + SADC). Lookup picks the most
 * favourable rule among all groups that apply.
 */
export function groupsForNationality(code: string): NationalityGroup[] {
  const cc = String(code || '').trim().toUpperCase();
  const groups: NationalityGroup[] = [];
  if (cc === 'RW') groups.push('R');
  if (EAC_CODES.has(cc)) groups.push('EAC');
  if (SADC_CODES.has(cc)) groups.push('SADC');
  if (AFRICAN_CODES.has(cc) && cc !== 'RW' && !EAC_CODES.has(cc) && !SADC_CODES.has(cc)) {
    groups.push('AF');
  }
  if (!AFRICAN_CODES.has(cc)) groups.push('INT');
  // Safety: unknown codes fall through to International so a rule always exists.
  if (groups.length === 0) groups.push('INT');
  return groups;
}

export interface NationalityInfo {
  code: string;
  name: string;
  flag: string;
  continent: string;
  groups: NationalityGroup[];
}

export const NATIONALITIES: NationalityInfo[] = RAW_COUNTRIES
  .map(([code, name, continent]) => ({
    code,
    name,
    flag: flagFor(code),
    continent,
    groups: groupsForNationality(code),
  }))
  .sort((a, b) => a.name.localeCompare(b.name));

export function nationalityByCode(code?: string | null): NationalityInfo | undefined {
  const cc = String(code || '').trim().toUpperCase();
  return NATIONALITIES.find((n) => n.code === cc);
}

export function nationalityByName(name?: string | null): NationalityInfo | undefined {
  const key = String(name || '').trim().toLowerCase();
  if (!key) return undefined;
  return NATIONALITIES.find((n) => n.name.toLowerCase() === key);
}

/* -------------------------------------------------------------------------- */
/* Rule matrix                                                                */
/* -------------------------------------------------------------------------- */

export interface TravelRequirementRuleData {
  destinationCode: string;
  group: NationalityGroup;
  passport: string;
  visaNeeded: VisaNeeded;
  howToGet: string;
  amount: string;
  /** Numeric USD equivalent used only to compare overlapping groups. */
  feeUsd?: number | null;
  yellowFever: YellowFever;
  officialUrl: string;
  notes?: string;
  alsoCarry?: string[];
  verify?: boolean;
}

export interface RequirementInput {
  passport?: string;
  visaNeeded?: VisaNeeded;
  howToGet?: string;
  amount?: string;
  feeUsd?: number | null;
  yellowFever?: YellowFever;
  officialUrl?: string;
  notes?: string;
  verify?: boolean;
}

export interface NationalityException extends RequirementInput {
  destinationCode: string;
  nationalityCodes: string[];
}

type DestRuleMap = Record<NationalityGroup, RequirementInput>;

function baseRule(overrides: RequirementInput & { destinationCode: string; group: NationalityGroup; officialUrl: string }): TravelRequirementRuleData {
  return {
    passport: DEFAULT_PASSPORT,
    visaNeeded: 'Yes',
    howToGet: 'Apply online before travel',
    amount: 'Check the official immigration website',
    feeUsd: null,
    yellowFever: 'Recommended',
    notes: undefined,
    verify: false,
    ...overrides,
  };
}

const RW = DESTINATIONS.find((d) => d.code === 'RW')!;
const UG = DESTINATIONS.find((d) => d.code === 'UG')!;
const KE = DESTINATIONS.find((d) => d.code === 'KE')!;
const TZ = DESTINATIONS.find((d) => d.code === 'TZ')!;
const CD = DESTINATIONS.find((d) => d.code === 'CD')!;
const ZM = DESTINATIONS.find((d) => d.code === 'ZM')!;
const MW = DESTINATIONS.find((d) => d.code === 'MW')!;
const ZW = DESTINATIONS.find((d) => d.code === 'ZW')!;
const MZ = DESTINATIONS.find((d) => d.code === 'MZ')!;
const ZA = DESTINATIONS.find((d) => d.code === 'ZA')!;

const RWANDA_RULES: DestRuleMap = {
  R: {
    visaNeeded: 'No',
    howToGet: 'No application needed',
    amount: '$0',
    feeUsd: 0,
    yellowFever: 'Recommended',
    notes: 'Rwandan citizens: no visa. Yellow fever certificate is required for travellers arriving from yellow fever countries or outbreak areas.',
  },
  EAC: {
    visaNeeded: 'Free',
    howToGet: 'Pay ON ARRIVAL — free entry pass issued on arrival',
    amount: '$0 (free entry pass, up to 6 months)',
    feeUsd: 0,
    yellowFever: 'Recommended',
    notes: 'East African Community citizens receive a free entry pass on arrival, valid up to 6 months. Yellow fever certificate is required for travellers arriving from yellow fever countries or outbreak areas.',
  },
  AF: {
    visaNeeded: 'Free',
    howToGet: 'Pay ON ARRIVAL — free visa on arrival',
    amount: '$0 (African Union, Commonwealth and La Francophonie members; up to 30 days, some nationalities up to 90 days)',
    feeUsd: 0,
    yellowFever: 'Recommended',
    notes: 'African Union, Commonwealth and La Francophonie members get a free visa on arrival, up to 30 days. Some nationalities get up to 90 days free. Yellow fever certificate is required for travellers arriving from yellow fever countries or outbreak areas.',
    verify: true,
  },
  SADC: {
    visaNeeded: 'Free',
    howToGet: 'Pay ON ARRIVAL — free visa on arrival',
    amount: '$0 (African Union, Commonwealth and La Francophonie members; up to 30 days, some nationalities up to 90 days)',
    feeUsd: 0,
    yellowFever: 'Recommended',
    notes: 'African Union, Commonwealth and La Francophonie members get a free visa on arrival, up to 30 days. Some nationalities get up to 90 days free. Yellow fever certificate is required for travellers arriving from yellow fever countries or outbreak areas.',
    verify: true,
  },
  INT: {
    visaNeeded: 'Yes',
    howToGet: 'Pay ON ARRIVAL or apply online before travel (IremboGov)',
    amount: 'Single entry (30 days) $50 · Multiple entry (90 days) $70 (pay on arrival in clean USD cash)',
    feeUsd: 50,
    yellowFever: 'Recommended',
    notes: 'Visa on arrival OR apply online first at IremboGov. Yellow fever certificate is required for travellers arriving from yellow fever countries or outbreak areas.',
  },
};

const UGANDA_YF_NOTES =
  'Yellow fever: Uganda immigration said on 2 Oct 2026 it is no longer mandatory [VERIFY], but some health agencies still list it as required — carry your WHO certificate. Check current health advisories (Ebola alerts were issued in 2026) before travel.';
const UGANDA_EXCEPTIONS_NOTE =
  'About 40 countries were declared visa-free in 2026 (not including the US and Europe). Check the official "visa exempt countries" page for your nationality.';

const UGANDA_RULES: DestRuleMap = {
  R: {
    visaNeeded: 'No',
    howToGet: 'No application needed',
    amount: '$0 (stay up to about 3 months)',
    feeUsd: 0,
    yellowFever: 'Recommended',
    notes: UGANDA_YF_NOTES,
  },
  EAC: {
    visaNeeded: 'No',
    howToGet: 'No application needed',
    amount: '$0 (stay up to about 3 months)',
    feeUsd: 0,
    yellowFever: 'Recommended',
    notes: UGANDA_YF_NOTES,
  },
  SADC: {
    visaNeeded: 'Free',
    howToGet: 'Apply ONLINE before travel (e-visa)',
    amount: 'Single-entry tourist visa $50 (+ bank charge) · East Africa Tourist Visa $100 (Uganda + Kenya + Rwanda, 90 days, multiple entry)',
    feeUsd: 50,
    yellowFever: 'Recommended',
    notes: `${UGANDA_EXCEPTIONS_NOTE} ${UGANDA_YF_NOTES}`,
    verify: true,
  },
  AF: {
    visaNeeded: 'Yes',
    howToGet: 'Apply ONLINE before travel (e-visa) — visa on arrival is generally NOT available',
    amount: 'Single-entry tourist visa $50 (+ bank charge) · East Africa Tourist Visa $100 (Uganda + Kenya + Rwanda, 90 days, multiple entry)',
    feeUsd: 50,
    yellowFever: 'Recommended',
    notes: `E-visa MUST be obtained before travel; airlines/border can refuse entry without the approval letter. Apply for the East Africa Tourist Visa at the country you enter first. ${UGANDA_EXCEPTIONS_NOTE} ${UGANDA_YF_NOTES}`,
    verify: true,
  },
  INT: {
    visaNeeded: 'Yes',
    howToGet: 'Apply ONLINE before travel (e-visa) — visa on arrival is generally NOT available',
    amount: 'Single-entry tourist visa $50 (+ bank charge) · East Africa Tourist Visa $100 (Uganda + Kenya + Rwanda, 90 days, multiple entry)',
    feeUsd: 50,
    yellowFever: 'Recommended',
    notes: `E-visa MUST be obtained before travel; airlines/border can refuse entry without the approval letter. Apply for the East Africa Tourist Visa at the country you enter first. ${UGANDA_EXCEPTIONS_NOTE} ${UGANDA_YF_NOTES}`,
    verify: true,
  },
};

const KENYA_YF_NOTES = 'Yellow fever certificate is required if arriving from a yellow fever country.';

const KENYA_RULES: DestRuleMap = {
  R: {
    visaNeeded: 'No',
    howToGet: 'No application needed',
    amount: '$0 (stay up to 180 days)',
    feeUsd: 0,
    yellowFever: 'Recommended',
    notes: `No eTA required. ${KENYA_YF_NOTES}`,
  },
  EAC: {
    visaNeeded: 'No',
    howToGet: 'No application needed',
    amount: '$0 (stay up to 180 days)',
    feeUsd: 0,
    yellowFever: 'Recommended',
    notes: `No eTA required. ${KENYA_YF_NOTES}`,
  },
  SADC: {
    visaNeeded: 'No',
    howToGet: 'No application needed',
    amount: '$0 (usually up to 60 days; some nationalities up to 90 days)',
    feeUsd: 0,
    yellowFever: 'Recommended',
    notes: `No eTA for most African countries. Stay is usually up to 60 days; some nationalities (e.g. South Africa, Zambia, Zimbabwe, Namibia) may stay up to 90 days. ${KENYA_YF_NOTES}`,
  },
  AF: {
    visaNeeded: 'No',
    howToGet: 'No application needed',
    amount: '$0 (usually up to 60 days; some nationalities up to 90 days)',
    feeUsd: 0,
    yellowFever: 'Recommended',
    notes: `No eTA for most African countries. Exceptions: Libya and Somalia must apply for an eTA. Stay is usually up to 60 days; some nationalities (e.g. South Africa, Zambia, Zimbabwe, Namibia) may stay up to 90 days. ${KENYA_YF_NOTES}`,
  },
  INT: {
    visaNeeded: 'Yes',
    howToGet: 'Apply ONLINE before travel (eTA) — apply at least 3 days before',
    amount: 'About $30 (up to $32.50)',
    feeUsd: 30,
    yellowFever: 'Recommended',
    notes: `Electronic Travel Authorisation (eTA) is REQUIRED before travel. Visa on arrival is no longer offered. ${KENYA_YF_NOTES}`,
  },
};

const TANZANIA_REFERRAL_NOTE =
  'Important: 24 listed nationalities cannot get a visa on arrival or e-visa the normal way — they need a "referral visa" approved in advance (can take 2–6 weeks). Check the official list on the immigration website before booking.';
const TANZANIA_YF_NOTE = 'Yellow fever certificate is required if arriving from a yellow fever country, including after transit through one.';

const TANZANIA_RULES: DestRuleMap = {
  R: {
    visaNeeded: 'No',
    howToGet: 'No application needed',
    amount: '$0',
    feeUsd: 0,
    yellowFever: 'Recommended',
    notes: TANZANIA_YF_NOTE,
  },
  EAC: {
    visaNeeded: 'No',
    howToGet: 'No application needed',
    amount: '$0',
    feeUsd: 0,
    yellowFever: 'Recommended',
    notes: TANZANIA_YF_NOTE,
  },
  SADC: {
    visaNeeded: 'No',
    howToGet: 'No application needed',
    amount: '$0 (visa exempt)',
    feeUsd: 0,
    yellowFever: 'Recommended',
    notes: `Most SADC nationalities are visa exempt — confirm on the official immigration website before travel. ${TANZANIA_YF_NOTE}`,
    verify: true,
  },
  AF: {
    visaNeeded: 'Yes',
    howToGet: 'Pay ON ARRIVAL or apply online before travel (e-Visa)',
    amount: 'Usually $50 (pay in clean $50 or $100 USD notes)',
    feeUsd: 50,
    yellowFever: 'Recommended',
    notes: `${TANZANIA_REFERRAL_NOTE} ${TANZANIA_YF_NOTE}`,
    verify: true,
  },
  INT: {
    visaNeeded: 'Yes',
    howToGet: 'Pay ON ARRIVAL or apply online before travel (e-Visa)',
    amount: 'Usually $50 · US citizens $100 (pay in clean $50 or $100 USD notes)',
    feeUsd: 50,
    yellowFever: 'Recommended',
    notes: `${TANZANIA_REFERRAL_NOTE} ${TANZANIA_YF_NOTE}`,
    verify: true,
  },
};

const DRC_BASE: RequirementInput = {
  visaNeeded: 'Yes',
  howToGet: 'Apply ONLINE before travel (e-visa) — no visa on arrival',
  amount: 'One-month single entry about $100 · Six-month multiple entry about $450 · plus a mandatory $90 border fee paid ON ARRIVAL',
  feeUsd: 100,
  yellowFever: 'Required',
  notes:
    'Also needed: return ticket, proof of accommodation and purpose of travel. 44 African countries were listed as eligible for the e-visa in 2026. Yellow fever: REQUIRED — carry the WHO yellow card. Health notice: Ebola alerts exist for Ituri and Nord-Kivu; check advisories. Travel to eastern DR Congo may carry security risks.',
  verify: true,
};

const DRC_RULES: DestRuleMap = {
  R: {
    ...DRC_BASE,
    howToGet: 'Check visa status on the official portal — apply ONLINE before travel (e-visa)',
    notes: `EAC nationals: check your visa status on the official portal. ${DRC_BASE.notes}`,
  },
  EAC: {
    ...DRC_BASE,
    howToGet: 'Check visa status on the official portal — apply ONLINE before travel (e-visa)',
    notes: `Kenya treats DRC as EAC: check your visa status on the official portal. ${DRC_BASE.notes}`,
  },
  SADC: DRC_BASE,
  AF: DRC_BASE,
  INT: DRC_BASE,
};

const ZAMBIA_FEES_NOTE =
  'Fees from 1 Jan 2026: Single entry $50 · Double entry $80 · Multiple entry $80 · KAZA Univisa (Zambia + Zimbabwe) $50 · Day tripper $10.';
const ZAMBIA_YF = 'Yellow fever certificate is required if arriving from a yellow fever country.';

const ZAMBIA_RULES: DestRuleMap = {
  R: {
    visaNeeded: 'Yes',
    howToGet: 'Pay ON ARRIVAL or apply online before travel',
    amount: 'Single entry $50 · Double entry $80 · Multiple entry $80 · KAZA Univisa $50 · Day tripper $10',
    feeUsd: 50,
    yellowFever: 'Recommended',
    notes: `Visa on arrival, or apply online first. ${ZAMBIA_FEES_NOTE} ${ZAMBIA_YF}`,
  },
  EAC: {
    visaNeeded: 'Yes',
    howToGet: 'Pay ON ARRIVAL or apply online before travel',
    amount: 'Single entry $50 · Double entry $80 · Multiple entry $80 · KAZA Univisa $50 · Day tripper $10',
    feeUsd: 50,
    yellowFever: 'Recommended',
    notes: `Rwanda, Burundi and DR Congo: visa on arrival or apply online first. ${ZAMBIA_FEES_NOTE} ${ZAMBIA_YF}`,
  },
  SADC: {
    visaNeeded: 'No',
    howToGet: 'No application needed (visa exempt)',
    amount: '$0 (up to 90 days per year)',
    feeUsd: 0,
    yellowFever: 'Recommended',
    notes: `Zambia exempts about 167 countries (including SADC, most of the EU, US and UK) for up to 90 days per year. ${ZAMBIA_YF}`,
    verify: true,
  },
  AF: {
    visaNeeded: 'No',
    howToGet: 'No application needed if visa exempt — otherwise pay ON ARRIVAL or apply online first',
    amount: '$0 (up to 90 days per year)',
    feeUsd: 0,
    yellowFever: 'Recommended',
    notes: `About 167 countries are visa exempt (up to 90 days per year). If your nationality is not exempt, you can pay on arrival or apply online first: Single entry $50, double/multiple $80. ${ZAMBIA_FEES_NOTE} ${ZAMBIA_YF}`,
    verify: true,
  },
  INT: {
    visaNeeded: 'No',
    howToGet: 'No application needed if visa exempt — otherwise pay ON ARRIVAL or apply online first',
    amount: '$0 (up to 90 days per year)',
    feeUsd: 0,
    yellowFever: 'Recommended',
    notes: `About 167 countries are visa exempt, including most of the EU, US and UK (up to 90 days per year). If your nationality is not exempt, you can pay on arrival or apply online first: Single entry $50, double/multiple $80. ${ZAMBIA_FEES_NOTE} ${ZAMBIA_YF}`,
    verify: true,
  },
};

const MALAWI_VOA_NOTE =
  'Malawi brought back visa requirements on 3 Jan 2026. Since 24 Feb 2026 most nationalities (about 160) can get a visa ON ARRIVAL; applying online first is recommended. A smaller group must apply before travel. Fees depend on visa category — confirm the current fee on evisa.gov.mw before paying.';
const MALAWI_YF = 'Yellow fever certificate is required if arriving from a yellow fever country.';

const MALAWI_RULES: DestRuleMap = {
  R: {
    visaNeeded: 'Yes',
    howToGet: 'Pay ON ARRIVAL or apply online before travel — confirm on evisa.gov.mw',
    amount: 'Fee depends on visa category — confirm on evisa.gov.mw',
    yellowFever: 'Recommended',
    notes: `[VERIFY] Sources conflict for Rwanda: visa-free vs e-visa required. Confirm on evisa.gov.mw before travel. ${MALAWI_VOA_NOTE} ${MALAWI_YF}`,
    verify: true,
  },
  EAC: {
    visaNeeded: 'Yes',
    howToGet: 'Pay ON ARRIVAL or apply online before travel (e-visa recommended)',
    amount: 'Fee depends on visa category — confirm on evisa.gov.mw',
    yellowFever: 'Recommended',
    notes: `${MALAWI_VOA_NOTE} ${MALAWI_YF}`,
    verify: true,
  },
  SADC: {
    visaNeeded: 'No',
    howToGet: 'No application needed (visa free)',
    amount: '$0',
    feeUsd: 0,
    yellowFever: 'Recommended',
    notes: `Mostly visa free for SADC nationalities (e.g. Tanzania, Zambia, Zimbabwe, Mozambique, South Africa). ${MALAWI_YF}`,
  },
  AF: {
    visaNeeded: 'Yes',
    howToGet: 'Pay ON ARRIVAL or apply online before travel (e-visa recommended)',
    amount: 'Fee depends on visa category — confirm on evisa.gov.mw',
    yellowFever: 'Recommended',
    notes: `${MALAWI_VOA_NOTE} ${MALAWI_YF}`,
    verify: true,
  },
  INT: {
    visaNeeded: 'Yes',
    howToGet: 'Pay ON ARRIVAL or apply online before travel (e-visa recommended)',
    amount: 'Fee depends on visa category — confirm on evisa.gov.mw',
    yellowFever: 'Recommended',
    notes: `${MALAWI_VOA_NOTE} ${MALAWI_YF}`,
    verify: true,
  },
};

const ZIMBABWE_CATEGORY_NOTE =
  'Zimbabwe uses 3 categories: Category A (visa free), Category B (pay on arrival or apply online) and Category C (must get the visa before travel at an embassy). If you are Category C, apply before travel; check the official list.';
const ZIMBABWE_YF = 'Yellow fever certificate is required if arriving from a yellow fever country.';
const ZIMBABWE_FEES_NOTE = 'Category B fees: Single entry $30 · Double entry $45 · Multiple entry $55 · KAZA Univisa $50.';

const ZIMBABWE_RULES: DestRuleMap = {
  R: {
    visaNeeded: 'Yes',
    howToGet: 'Pay ON ARRIVAL or apply online before travel (Category B)',
    amount: ZIMBABWE_FEES_NOTE,
    feeUsd: 30,
    yellowFever: 'Recommended',
    notes: `Rwanda is on Zimbabwe's visa on arrival list (Category B). ${ZIMBABWE_CATEGORY_NOTE} ${ZIMBABWE_YF}`,
    verify: true,
  },
  EAC: {
    visaNeeded: 'Yes',
    howToGet: 'Pay ON ARRIVAL or apply online before travel (Category B)',
    amount: ZIMBABWE_FEES_NOTE,
    feeUsd: 30,
    yellowFever: 'Recommended',
    notes: `${ZIMBABWE_CATEGORY_NOTE} ${ZIMBABWE_YF}`,
    verify: true,
  },
  SADC: {
    visaNeeded: 'No',
    howToGet: 'No application needed (Category A — visa free)',
    amount: '$0',
    feeUsd: 0,
    yellowFever: 'Recommended',
    notes: `Visa free for most SADC nationalities (e.g. South Africa, Zambia, Botswana, Namibia). ${ZIMBABWE_YF}`,
    verify: true,
  },
  AF: {
    visaNeeded: 'Yes',
    howToGet: 'Pay ON ARRIVAL or apply online before travel (Category B)',
    amount: ZIMBABWE_FEES_NOTE,
    feeUsd: 30,
    yellowFever: 'Recommended',
    notes: `${ZIMBABWE_CATEGORY_NOTE} ${ZIMBABWE_YF}`,
    verify: true,
  },
  INT: {
    visaNeeded: 'Yes',
    howToGet: 'Pay ON ARRIVAL or apply online before travel (Category B)',
    amount: ZIMBABWE_FEES_NOTE,
    feeUsd: 30,
    yellowFever: 'Recommended',
    notes: `${ZIMBABWE_CATEGORY_NOTE} ${ZIMBABWE_YF}`,
    verify: true,
  },
};

const MOZAMBIQUE_YF = 'Yellow fever certificate is required if arriving from a yellow fever country.';
const MOZAMBIQUE_BASE: RequirementInput = {
  visaNeeded: 'Yes',
  howToGet: 'Pay ON ARRIVAL or apply online before travel (e-visa)',
  amount: 'About $50 (single-entry e-visa; visa on arrival up to 30 days, pay in USD or meticais)',
  feeUsd: 50,
  yellowFever: 'Recommended',
  notes:
    'Visa on arrival (up to 30 days) is available at airports and most land borders, OR apply online for an e-visa. On arrival you need: passport, return ticket, proof of accommodation and proof of funds. About 29 countries are visa exempt but some must pay a 650 MZN fee on entry and possibly register an ETA online [VERIFY — the ETA was reported suspended]. ' +
    MOZAMBIQUE_YF,
  verify: true,
};

const MOZAMBIQUE_RULES: DestRuleMap = {
  R: MOZAMBIQUE_BASE,
  EAC: MOZAMBIQUE_BASE,
  SADC: {
    visaNeeded: 'No',
    howToGet: 'No application needed (visa free for tourism)',
    amount: '$0 (up to 90 days; up to 30 days for some)',
    feeUsd: 0,
    yellowFever: 'Recommended',
    notes: `Visa free for SADC tourism up to 90 days (up to 30 days for some nationalities). About 29 countries are visa exempt but some must pay a 650 MZN fee on entry and possibly register an ETA online [VERIFY — the ETA was reported suspended]. ${MOZAMBIQUE_YF}`,
    verify: true,
  },
  AF: MOZAMBIQUE_BASE,
  INT: MOZAMBIQUE_BASE,
};

const SOUTH_AFRICA_YF_NOTE =
  'Yellow fever certificate REQUIRED by default for this route: South Africa requires it if arriving from or transiting more than 12 hours in a yellow fever country, which includes most countries on this route.';
const SOUTH_AFRICA_VISA_REQUIRED: RequirementInput = {
  visaNeeded: 'Yes',
  howToGet: 'Apply BEFORE travel at a South African embassy / VFS Global (no visa on arrival)',
  amount: 'R425 visa fee if a visa is required · ETA processing fee R500 from 17 Aug 2026 (visa-exempt travellers do not need it)',
  feeUsd: 25,
  yellowFever: 'Required',
  notes: `There is NO visa on arrival — visa-required travellers must apply before travel. Check the Home Affairs exemption list. ${SOUTH_AFRICA_YF_NOTE}`,
  verify: true,
};

const SOUTH_AFRICA_RULES: DestRuleMap = {
  R: {
    ...SOUTH_AFRICA_VISA_REQUIRED,
    notes: `[VERIFY] Check the Home Affairs exemption list: Rwandan nationals may be visa-exempt for short stays. If not exempt, apply before travel (no visa on arrival). ${SOUTH_AFRICA_YF_NOTE}`,
  },
  EAC: {
    ...SOUTH_AFRICA_VISA_REQUIRED,
    notes: `Check the Home Affairs exemption list. Kenya was listed as requiring a visa in a 2026 source [VERIFY]. Visa-required travellers apply before travel (no visa on arrival). ${SOUTH_AFRICA_YF_NOTE}`,
  },
  SADC: {
    visaNeeded: 'No',
    howToGet: 'No application needed (visa free)',
    amount: '$0 (30–90 days)',
    feeUsd: 0,
    yellowFever: 'Required',
    notes: `SADC and about 32 African countries are visa free for 30–90 days (Botswana, Namibia, Zimbabwe, Zambia, Malawi, Mozambique, Tanzania and others). Check the Home Affairs exemption list. ${SOUTH_AFRICA_YF_NOTE}`,
    verify: true,
  },
  AF: {
    ...SOUTH_AFRICA_VISA_REQUIRED,
    notes: `Nigeria, Egypt and others need a visa from a South African embassy (apply before travel). Kenya was listed as requiring one in a 2026 source [VERIFY]. Check the Home Affairs exemption list. ${SOUTH_AFRICA_YF_NOTE}`,
  },
  INT: {
    visaNeeded: 'No',
    howToGet: 'No application needed for visa-exempt nationalities; others apply before travel via VFS Global or e-visa/ETA (no visa on arrival)',
    amount: '$0 for visa-free stays (30–90 days) · R425 visa fee if a visa is required · ETA processing fee R500 from 17 Aug 2026',
    feeUsd: 0,
    yellowFever: 'Required',
    notes: `Many Western countries are visa free for 30–90 days. Other nationalities must apply before travel via VFS Global or the e-visa/ETA. Check the Home Affairs exemption list. ${SOUTH_AFRICA_YF_NOTE}`,
    verify: true,
  },
};

const RULE_MATRIX: Record<string, DestRuleMap> = {
  RW: RWANDA_RULES,
  UG: UGANDA_RULES,
  KE: KENYA_RULES,
  TZ: TANZANIA_RULES,
  CD: DRC_RULES,
  ZM: ZAMBIA_RULES,
  MW: MALAWI_RULES,
  ZW: ZIMBABWE_RULES,
  MZ: MOZAMBIQUE_RULES,
  ZA: SOUTH_AFRICA_RULES,
};

const DESTINATION_META: Record<string, { officialUrl: string; name: string }> = {
  RW: { name: RW.name, officialUrl: RW.officialUrl },
  UG: { name: UG.name, officialUrl: UG.officialUrl },
  KE: { name: KE.name, officialUrl: KE.officialUrl },
  TZ: { name: TZ.name, officialUrl: TZ.officialUrl },
  CD: { name: CD.name, officialUrl: CD.officialUrl },
  ZM: { name: ZM.name, officialUrl: ZM.officialUrl },
  MW: { name: MW.name, officialUrl: MW.officialUrl },
  ZW: { name: ZW.name, officialUrl: ZW.officialUrl },
  MZ: { name: MZ.name, officialUrl: MZ.officialUrl },
  ZA: { name: ZA.name, officialUrl: ZA.officialUrl },
};

export const DEFAULT_RULES: TravelRequirementRuleData[] = Object.entries(RULE_MATRIX).flatMap(
  ([destinationCode, groups]) =>
    (Object.keys(groups) as NationalityGroup[]).map((group) =>
      baseRule({
        destinationCode,
        group,
        officialUrl: DESTINATION_META[destinationCode].officialUrl,
        ...groups[group],
      }),
    ),
);

export const NATIONALITY_EXCEPTIONS: NationalityException[] = [
  {
    destinationCode: 'KE',
    nationalityCodes: ['LY', 'SO'],
    visaNeeded: 'Yes',
    howToGet: 'Apply ONLINE before travel (eTA) — apply at least 3 days before',
    amount: 'About $30 (up to $32.50)',
    feeUsd: 30,
    yellowFever: 'Recommended',
    notes: 'Most African nationalities do not need an eTA for Kenya, but Libya and Somalia must apply for an eTA before travel. Apply online at least 3 days before travel. Yellow fever certificate is required if arriving from a yellow fever country.',
    verify: true,
  },
  {
    destinationCode: 'TZ',
    nationalityCodes: ['US'],
    howToGet: 'Pay ON ARRIVAL or apply online before travel (e-Visa)',
    amount: '$100 for US citizens (pay in clean $50 or $100 USD notes)',
    feeUsd: 100,
    yellowFever: 'Recommended',
    notes: `${TANZANIA_REFERRAL_NOTE} ${TANZANIA_YF_NOTE}`,
    verify: true,
  },
  {
    destinationCode: 'ZM',
    nationalityCodes: ['KE'],
    visaNeeded: 'No',
    howToGet: 'No application needed (visa exempt)',
    amount: '$0 (up to 90 days per year)',
    feeUsd: 0,
    yellowFever: 'Recommended',
    notes: `Kenya is among the nationalities visa exempt for Zambia (up to 90 days per year). ${ZAMBIA_YF}`,
  },
  {
    destinationCode: 'ZW',
    nationalityCodes: ['GB', 'CA', 'IE', 'CN'],
    amount: 'Single entry $55 · Double entry $45 · Multiple entry $55 · KAZA Univisa $50 (higher fee for UK, Canada, Ireland, China and some others)',
    feeUsd: 55,
    notes: `UK, Canada, Ireland, China and some other nationalities pay more (e.g. UK single entry $55). ${ZIMBABWE_CATEGORY_NOTE} ${ZIMBABWE_YF}`,
    verify: true,
  },
];

export function defaultRuleFor(destinationCode: string, group: NationalityGroup): TravelRequirementRuleData | undefined {
  const code = String(destinationCode || '').trim().toUpperCase();
  return DEFAULT_RULES.find((r) => r.destinationCode === code && r.group === group);
}

export function defaultExceptionFor(destinationCode: string, nationalityCode: string): NationalityException | undefined {
  const dest = String(destinationCode || '').trim().toUpperCase();
  const nat = String(nationalityCode || '').trim().toUpperCase();
  return NATIONALITY_EXCEPTIONS.find(
    (ex) => ex.destinationCode === dest && ex.nationalityCodes.includes(nat),
  );
}

const VISA_RANK: Record<VisaNeeded, number> = { No: 0, Free: 1, Yes: 2 };

/**
 * Picks the most favourable rule when a nationality belongs to multiple
 * groups (e.g. Tanzania = EAC + SADC, DR Congo = EAC + SADC). Lower visa
 * requirement wins, then lower fee, then the earlier group in `preference`.
 */
export function pickMostFavourable(
  rules: Array<{ group: NationalityGroup; rule: TravelRequirementRuleData }>,
  preference: NationalityGroup[] = ['R', 'EAC', 'SADC', 'AF', 'INT'],
): { group: NationalityGroup; rule: TravelRequirementRuleData } | undefined {
  if (rules.length === 0) return undefined;
  const pref = (g: NationalityGroup) => {
    const i = preference.indexOf(g);
    return i === -1 ? 99 : i;
  };
  return [...rules].sort((a, b) => {
    const visaDiff = VISA_RANK[a.rule.visaNeeded] - VISA_RANK[b.rule.visaNeeded];
    if (visaDiff !== 0) return visaDiff;
    const feeA = a.rule.feeUsd ?? Number.MAX_SAFE_INTEGER;
    const feeB = b.rule.feeUsd ?? Number.MAX_SAFE_INTEGER;
    if (feeA !== feeB) return feeA - feeB;
    return pref(a.group) - pref(b.group);
  })[0];
}
