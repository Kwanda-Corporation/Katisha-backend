export interface SeedSetting {
  key: string;
  value: any;
  description: string;
}

export interface SeedAgency {
  name: string;
  email: string;
  phone: string;
  address: string;
  provinces: string[];
  accountNumber: string;
  accountType: 'mom' | 'airtel' | 'mpesa';
  accountName: string;
}

export interface SeedStop {
  name: string;
  order: number;
  price?: number;
  country?: string;
}

export interface SeedRoute {
  agencyName: string;
  type: 'east_africa';
  origin: string;
  destination: string;
  price: number;
  stops: SeedStop[];
  provinces: string[];
  countries?: string[];
  estimatedDuration: string;
  departureTimes?: string[];
}

export const SEED_SETTINGS: SeedSetting[] = [
  {
    key: 'system_fee_percentage',
    value: 4,
    description: 'Percentage of the ticket price charged as system service fee, capped (East Africa 500-1,500 RWF per seat)',
  },
  {
    key: 'free_ticket_enabled',
    value: true,
    description: 'Enable automatic free ticket rewards for frequent travelers',
  },
  {
    key: 'free_ticket_threshold',
    value: 20,
    description: 'Number of paid bookings needed to earn one free ticket',
  },
  {
    key: 'system_payout_phone',
    value: '+250793216191',
    description: 'Phone number where net ticket payouts are sent',
  },
  {
    key: 'system_payout_method',
    value: 'mom',
    description: 'Mobile money operator used for payouts to the system phone',
  },
];

// East African cross-border bus operators (Nyabugogo terminal, Kigali).
export const SEED_AGENCIES: SeedAgency[] = [
  {
    name: 'Volcano Express',
    email: 'info@volcanoexpress.rw',
    phone: '+250788100006',
    address: 'KN 4 Ave M. Peace Plaza, Kigali',
    provinces: ['Kigali', 'Northern', 'Southern', 'Western', 'Eastern'],
    accountNumber: '250788000016',
    accountType: 'mom',
    accountName: 'Volcano Express Ltd',
  },
  {
    name: 'RITCO Express',
    email: 'info@ritco.rw',
    phone: '+250788100010',
    address: 'Nyamirambo Street, Kigali',
    provinces: ['Kigali', 'Southern', 'Northern', 'Western', 'Eastern'],
    accountNumber: '250788000020',
    accountType: 'mom',
    accountName: 'Rwanda Interlink Transport Company Ltd',
  },
  {
    name: 'Jaguar Executive Coaches',
    email: 'info@jaguarcoaches.rw',
    phone: '+250788100011',
    address: 'Avenue de la Paix, Nyabugogo, Kigali',
    provinces: ['Kigali', 'Northern', 'Eastern'],
    accountNumber: '250788000021',
    accountType: 'mom',
    accountName: 'Jaguar Executive Coaches Ltd',
  },
  {
    name: 'Trinity Express',
    email: 'info@trinityexpress.rw',
    phone: '+250788100012',
    address: 'Nyabugogo Bus Terminal, Kigali',
    provinces: ['Kigali', 'Northern', 'Eastern'],
    accountNumber: '250788000022',
    accountType: 'airtel',
    accountName: 'Trinity Transporters & Distributors Co. Ltd',
  },
  {
    name: 'Simba Coach',
    email: 'info@simbacoach.co.ke',
    phone: '+254722201234',
    address: 'Kumasi Road, Nairobi, Kenya',
    provinces: ['Kigali', 'Northern', 'Eastern'],
    accountNumber: '254722201234',
    accountType: 'mpesa',
    accountName: 'Simba Coach Ltd',
  },
  {
    name: 'Mash Poa',
    email: 'info@mashpoa.com',
    phone: '+254737648411',
    address: 'Nairobi, Kenya',
    provinces: ['Kigali', 'Northern', 'Eastern'],
    accountNumber: '254737648411',
    accountType: 'mpesa',
    accountName: 'Mash East Africa Ltd',
  },
];

// Helper: build ordered cross-border stops with per-stop country.
function SE(names: string[], prices: number[], countries: string[]): SeedStop[] {
  return names.map((name, i) => ({ name, order: i, price: prices[i] ?? 0, country: countries[i] }));
}

const BASE_ROUTES: SeedRoute[] = [  // ══════════════════════════════════════════════════════════════════
  //  EAST AFRICAN (CROSS-BORDER) ROUTES — Kigali to the region
  //  Fares are real-world figures researched from operator publications,
  //  booking platforms and travel guides (2024–2026).
  // ══════════════════════════════════════════════════════════════════

  // ── TRINITY EXPRESS (official fares: trinityexpress.rw / trinityexpressbus.store) ──
  {
    agencyName: 'Trinity Express',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Kampala',
    price: 38000,
    stops: SE(['Kigali', 'Gatuna', 'Kabale', 'Mbarara', 'Kampala'], [0, 8000, 15000, 25000, 38000], ['Rwanda', 'Rwanda', 'Uganda', 'Uganda', 'Uganda']),
    provinces: ['Kigali', 'Northern'],
    countries: ['Rwanda', 'Uganda'],
    estimatedDuration: '9h 00m',
  },
  {
    agencyName: 'Trinity Express',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Mbarara',
    price: 25000,
    stops: SE(['Kigali', 'Gatuna', 'Kabale', 'Mbarara'], [0, 8000, 15000, 25000], ['Rwanda', 'Rwanda', 'Uganda', 'Uganda']),
    provinces: ['Kigali', 'Northern'],
    countries: ['Rwanda', 'Uganda'],
    estimatedDuration: '7h 00m',
  },
  {
    agencyName: 'Trinity Express',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Busia',
    price: 55000,
    stops: SE(['Kigali', 'Gatuna', 'Kabale', 'Mbarara', 'Kampala', 'Busia'], [0, 8000, 15000, 25000, 38000, 55000], ['Rwanda', 'Rwanda', 'Uganda', 'Uganda', 'Uganda', 'Uganda']),
    provinces: ['Kigali', 'Northern'],
    countries: ['Rwanda', 'Uganda'],
    estimatedDuration: '12h 00m',
  },
  {
    agencyName: 'Trinity Express',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Nairobi',
    price: 75000,
    stops: SE(['Kigali', 'Gatuna', 'Kabale', 'Mbarara', 'Kampala', 'Busia', 'Nairobi'], [0, 8000, 15000, 25000, 38000, 55000, 75000], ['Rwanda', 'Rwanda', 'Uganda', 'Uganda', 'Uganda', 'Uganda', 'Kenya']),
    provinces: ['Kigali', 'Northern'],
    countries: ['Rwanda', 'Uganda', 'Kenya'],
    estimatedDuration: '20h 00m',
  },
  {
    agencyName: 'Trinity Express',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Mombasa',
    price: 90000,
    stops: SE(['Kigali', 'Gatuna', 'Kabale', 'Mbarara', 'Kampala', 'Busia', 'Nairobi', 'Mombasa'], [0, 8000, 15000, 25000, 38000, 55000, 75000, 90000], ['Rwanda', 'Rwanda', 'Uganda', 'Uganda', 'Uganda', 'Uganda', 'Kenya', 'Kenya']),
    provinces: ['Kigali', 'Northern'],
    countries: ['Rwanda', 'Uganda', 'Kenya'],
    estimatedDuration: '30h 00m',
  },
  {
    agencyName: 'Trinity Express',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Juba',
    price: 90000,
    stops: SE(['Kigali', 'Gatuna', 'Kabale', 'Mbarara', 'Kampala', 'Gulu', 'Juba'], [0, 8000, 15000, 25000, 38000, 65000, 90000], ['Rwanda', 'Rwanda', 'Uganda', 'Uganda', 'Uganda', 'Uganda', 'South Sudan']),
    provinces: ['Kigali', 'Northern'],
    countries: ['Rwanda', 'Uganda', 'South Sudan'],
    estimatedDuration: '24h 00m',
  },
  {
    agencyName: 'Trinity Express',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Dar es Salaam',
    price: 60000,
    stops: SE(['Kigali', 'Rusumo', 'Nzega', 'Singida', 'Dodoma', 'Dar es Salaam'], [0, 7000, 25000, 40000, 50000, 60000], ['Rwanda', 'Rwanda', 'Tanzania', 'Tanzania', 'Tanzania', 'Tanzania']),
    provinces: ['Kigali', 'Eastern'],
    countries: ['Rwanda', 'Tanzania'],
    estimatedDuration: '26h 00m',
  },
  {
    agencyName: 'Trinity Express',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Dodoma',
    price: 50000,
    stops: SE(['Kigali', 'Rusumo', 'Nzega', 'Singida', 'Dodoma'], [0, 7000, 25000, 40000, 50000], ['Rwanda', 'Rwanda', 'Tanzania', 'Tanzania', 'Tanzania']),
    provinces: ['Kigali', 'Eastern'],
    countries: ['Rwanda', 'Tanzania'],
    estimatedDuration: '22h 00m',
  },

  // ── VOLCANO EXPRESS (Kigali → Kampala budget operator; Kigali → Bujumbura 4x/day) ──
  {
    agencyName: 'Volcano Express',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Kampala',
    price: 18000,
    stops: SE(['Kigali', 'Gatuna', 'Kabale', 'Mbarara', 'Kampala'], [0, 5000, 9000, 14000, 18000], ['Rwanda', 'Rwanda', 'Uganda', 'Uganda', 'Uganda']),
    provinces: ['Kigali', 'Northern'],
    countries: ['Rwanda', 'Uganda'],
    estimatedDuration: '9h 00m',
  },
  {
    agencyName: 'Volcano Express',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Bujumbura',
    price: 18000,
    stops: SE(['Kigali', 'Huye', 'Kanyaru', 'Bujumbura'], [0, 6000, 12000, 18000], ['Rwanda', 'Rwanda', 'Burundi', 'Burundi']),
    provinces: ['Kigali', 'Southern'],
    countries: ['Rwanda', 'Burundi'],
    estimatedDuration: '4h 30m',
  },

  // ── JAGUAR EXECUTIVE COACHES (Kigali–Kampala, UGX 40,000–50,000 standard) ──
  {
    agencyName: 'Jaguar Executive Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Kampala',
    price: 17000,
    stops: SE(['Kigali', 'Gatuna', 'Kabale', 'Mbarara', 'Kampala'], [0, 5000, 9000, 13000, 17000], ['Rwanda', 'Rwanda', 'Uganda', 'Uganda', 'Uganda']),
    provinces: ['Kigali', 'Northern'],
    countries: ['Rwanda', 'Uganda'],
    estimatedDuration: '9h 00m',
  },

  // ── RITCO EXPRESS (Kigali–Kampala standard fare) ──
  {
    agencyName: 'RITCO Express',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Kampala',
    price: 17000,
    stops: SE(['Kigali', 'Gatuna', 'Kabale', 'Mbarara', 'Kampala'], [0, 5000, 9000, 13000, 17000], ['Rwanda', 'Rwanda', 'Uganda', 'Uganda', 'Uganda']),
    provinces: ['Kigali', 'Northern'],
    countries: ['Rwanda', 'Uganda'],
    estimatedDuration: '9h 00m',
  },

  // ── SIMBA COACH (Nairobi → Kigali KES 5,500; Nairobi → Kampala KES 3,500) ──
  {
    agencyName: 'Simba Coach',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Kampala',
    price: 37000,
    stops: SE(['Kigali', 'Gatuna', 'Kabale', 'Mbarara', 'Kampala'], [0, 5000, 10000, 16000, 37000], ['Rwanda', 'Rwanda', 'Uganda', 'Uganda', 'Uganda']),
    provinces: ['Kigali', 'Northern'],
    countries: ['Rwanda', 'Uganda'],
    estimatedDuration: '9h 00m',
  },
  {
    agencyName: 'Simba Coach',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Nairobi',
    price: 58000,
    stops: SE(['Kigali', 'Gatuna', 'Kabale', 'Mbarara', 'Kampala', 'Busia', 'Nairobi'], [0, 5000, 10000, 16000, 37000, 45000, 58000], ['Rwanda', 'Rwanda', 'Uganda', 'Uganda', 'Uganda', 'Uganda', 'Kenya']),
    provinces: ['Kigali', 'Northern'],
    countries: ['Rwanda', 'Uganda', 'Kenya'],
    estimatedDuration: '22h 00m',
  },
  {
    agencyName: 'Simba Coach',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Mombasa',
    price: 80000,
    stops: SE(['Kigali', 'Gatuna', 'Kabale', 'Mbarara', 'Kampala', 'Busia', 'Nairobi', 'Mombasa'], [0, 5000, 10000, 16000, 37000, 45000, 58000, 80000], ['Rwanda', 'Rwanda', 'Uganda', 'Uganda', 'Uganda', 'Uganda', 'Kenya', 'Kenya']),
    provinces: ['Kigali', 'Northern'],
    countries: ['Rwanda', 'Uganda', 'Kenya'],
    estimatedDuration: '30h 00m',
  },

  // ── MASH POA (Kigali–Nairobi via Kampala ~20h; Kampala–Nairobi KES 3,500) ──
  {
    agencyName: 'Mash Poa',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Kampala',
    price: 18000,
    stops: SE(['Kigali', 'Gatuna', 'Kabale', 'Mbarara', 'Kampala'], [0, 5000, 9000, 14000, 18000], ['Rwanda', 'Rwanda', 'Uganda', 'Uganda', 'Uganda']),
    provinces: ['Kigali', 'Northern'],
    countries: ['Rwanda', 'Uganda'],
    estimatedDuration: '9h 00m',
  },
  {
    agencyName: 'Mash Poa',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Nairobi',
    price: 58000,
    stops: SE(['Kigali', 'Gatuna', 'Kabale', 'Mbarara', 'Kampala', 'Jinja', 'Eldoret', 'Nakuru', 'Nairobi'], [0, 5000, 9000, 14000, 18000, 25000, 40000, 48000, 58000], ['Rwanda', 'Rwanda', 'Uganda', 'Uganda', 'Uganda', 'Uganda', 'Kenya', 'Kenya', 'Kenya']),
    provinces: ['Kigali', 'Northern'],
    countries: ['Rwanda', 'Uganda', 'Kenya'],
    estimatedDuration: '20h 00m',
  },
];

// Real-world East African departure schedules (Kigali time). Where a specific
// operator timetable is published it is used; otherwise the route falls back to
// the typical departure window for that destination.
const SCHEDULE_BY_DESTINATION: Record<string, string[]> = {
  Kampala: ['07:00', '09:00'],
  Mbarara: ['07:00', '09:00'],
  Busia: ['07:00', '09:00'],
  Nairobi: ['06:00', '10:00'],
  Mombasa: ['06:00', '10:00'],
  Juba: ['06:00', '12:00'],
  Bujumbura: ['07:00', '09:00', '11:00'],
  'Dar es Salaam': ['04:00'],
  Dodoma: ['04:00'],
};

// Published operator timetables (researched) override the destination default.
// Trinity Express publishes Kigali→Kampala departures at 9AM/3PM/7PM/8PM/9PM,
// Kigali→Mbarara on the same schedule, Kigali→Nairobi at 2PM/4PM, and the
// Kigali→Dar es Salaam direct coach leaves Kigali around 4AM.
const OPERATOR_TIMES: Record<string, string[]> = {
  'Trinity Express|Kampala': ['09:00', '15:00', '19:00', '20:00', '21:00'],
  'Trinity Express|Mbarara': ['09:00', '15:00', '19:00', '20:00', '21:00'],
  'Trinity Express|Nairobi': ['14:00', '16:00'],
  'Trinity Express|Busia': ['14:00'],
  'Trinity Express|Dar es Salaam': ['04:00'],
  'Trinity Express|Dodoma': ['04:00'],
  'Volcano Express|Kampala': ['07:00', '08:00', '09:00'],
  'Volcano Express|Bujumbura': ['07:00', '08:00', '10:00'],
  'Jaguar Executive Coaches|Kampala': ['07:00', '09:00', '21:00'],
  'RITCO Express|Kampala': ['07:00', '09:00'],
  'Simba Coach|Nairobi': ['06:00', '10:00'],
  'Simba Coach|Mombasa': ['06:00', '10:00'],
  'Mash Poa|Nairobi': ['06:00', '10:00', '14:00'],
  'Mash Poa|Kampala': ['07:00', '09:00'],
};

function routeDepartureTimes(route: { agencyName: string; destination: string }): string[] {
  return (
    OPERATOR_TIMES[`${route.agencyName}|${route.destination}`] ||
    SCHEDULE_BY_DESTINATION[route.destination] ||
    ['07:00', '09:00']
  );
}

export const SEED_ROUTES: SeedRoute[] = BASE_ROUTES.map(r => ({
  ...r,
  departureTimes: routeDepartureTimes(r),
}));
