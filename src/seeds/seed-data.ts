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
  type: 'east_africa' | 'intercity';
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

// Bus operators on the platform: East African cross-border coaches and
// domestic intercity operators (both depart from Nyabugogo terminal, Kigali).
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

  // ── Domestic intercity operators (RURA-tariffed routes) ──
  {
    name: 'Horizon Express',
    email: 'info@horizonexpress.rw',
    phone: '+250788100013',
    address: 'Nyabugogo Bus Terminal, Kigali',
    provinces: ['Kigali', 'Southern', 'Northern'],
    accountNumber: '250788000023',
    accountType: 'mom',
    accountName: 'Horizon Express Ltd',
  },
  {
    name: 'Virunga Express',
    email: 'info@virungaexpress.rw',
    phone: '+250788100014',
    address: 'Nyabugogo Bus Terminal, Kigali',
    provinces: ['Kigali', 'Northern', 'Western'],
    accountNumber: '250788000024',
    accountType: 'mom',
    accountName: 'Virunga Express Ltd',
  },
  {
    name: 'Muhabura Express',
    email: 'info@muhaburaexpress.rw',
    phone: '+250788100015',
    address: 'Nyabugogo Bus Terminal, Kigali',
    provinces: ['Kigali', 'Northern', 'Western'],
    accountNumber: '250788000025',
    accountType: 'airtel',
    accountName: 'Muhabura Express Ltd',
  },
  {
    name: 'Omega Car',
    email: 'info@omegacar.rw',
    phone: '+250788100016',
    address: 'Nyabugogo Bus Terminal, Kigali',
    provinces: ['Kigali', 'Southern'],
    accountNumber: '250788000026',
    accountType: 'mom',
    accountName: 'Omega Car Transport Ltd',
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

// ── Domestic intercity routes (Kigali ↔ upcountry towns) ──
// Fares are the official RURA 2026 intercity bus tariffs (April 2026 price
// revision), extracted from the published tariff schedule.
function IC(agencyName: string, destination: string, price: number, province: string, estimatedDuration: string): SeedRoute {
  return {
    agencyName,
    type: 'intercity',
    origin: 'Kigali',
    destination,
    price,
    stops: [
      { name: 'Kigali', order: 0, price: 0, country: 'Rwanda' },
      { name: destination, order: 1, price, country: 'Rwanda' },
    ],
    provinces: ['Kigali', province],
    countries: ['Rwanda'],
    estimatedDuration,
  };
}

const INTERCITY_ROUTES: SeedRoute[] = [
  // RITCO Express — southern corridor + Musanze
  IC('RITCO Express', 'Muhanga', 2040, 'Southern', '1h 15m'),
  IC('RITCO Express', 'Ruhango', 2950, 'Southern', '1h 45m'),
  IC('RITCO Express', 'Nyanza', 3664, 'Southern', '2h 10m'),
  IC('RITCO Express', 'Huye', 5068, 'Southern', '2h 50m'),
  IC('RITCO Express', 'Nyamagabe', 6653, 'Southern', '3h 30m'),
  IC('RITCO Express', 'Musanze', 3821, 'Northern', '1h 55m'),

  // Volcano Express — southern corridor + Rubavu/Rusizi
  IC('Volcano Express', 'Muhanga', 2040, 'Southern', '1h 15m'),
  IC('Volcano Express', 'Ruhango', 2950, 'Southern', '1h 45m'),
  IC('Volcano Express', 'Nyanza', 3664, 'Southern', '2h 10m'),
  IC('Volcano Express', 'Huye', 5068, 'Southern', '2h 50m'),
  IC('Volcano Express', 'Nyamagabe', 6653, 'Southern', '3h 30m'),
  IC('Volcano Express', 'Rubavu', 6554, 'Western', '3h 00m'),
  IC('Volcano Express', 'Rusizi', 11445, 'Western', '5h 30m'),

  // Horizon Express — southern corridor
  IC('Horizon Express', 'Muhanga', 2040, 'Southern', '1h 15m'),
  IC('Horizon Express', 'Ruhango', 2950, 'Southern', '1h 45m'),
  IC('Horizon Express', 'Nyanza', 3664, 'Southern', '2h 10m'),
  IC('Horizon Express', 'Huye', 5068, 'Southern', '2h 50m'),
  IC('Horizon Express', 'Nyamagabe', 6653, 'Southern', '3h 30m'),

  // Virunga Express — northern corridor + Rubavu
  IC('Virunga Express', 'Musanze', 3821, 'Northern', '1h 55m'),
  IC('Virunga Express', 'Gicumbi', 2297, 'Northern', '1h 20m'),
  IC('Virunga Express', 'Rubavu', 6554, 'Western', '3h 00m'),

  // Muhabura Express — Musanze + Rubavu
  IC('Muhabura Express', 'Musanze', 3821, 'Northern', '1h 55m'),
  IC('Muhabura Express', 'Rubavu', 6554, 'Western', '3h 00m'),

  // Omega Car — Huye
  IC('Omega Car', 'Huye', 5068, 'Southern', '2h 50m'),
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
  // Domestic intercity fallbacks (frequent departures)
  Muhanga: ['06:00', '08:00', '10:00', '12:00', '14:00', '16:00', '18:00'],
  Ruhango: ['06:00', '08:00', '10:00', '12:00', '14:00', '16:00'],
  Nyanza: ['06:00', '08:00', '10:00', '12:00', '14:00', '16:00'],
  Huye: ['05:30', '07:00', '08:30', '10:00', '11:30', '13:00', '15:00', '17:00', '19:00'],
  Nyamagabe: ['06:00', '08:00', '10:00', '12:00', '14:00', '16:00'],
  Musanze: ['06:00', '07:00', '08:00', '09:00', '10:30', '12:00', '13:30', '15:00', '16:30', '18:00', '19:30'],
  Rubavu: ['05:30', '07:00', '08:30', '10:00', '11:30', '13:00', '14:30', '16:00', '17:30', '19:00'],
  Rusizi: ['05:30', '07:00', '09:00', '11:00'],
  Gicumbi: ['07:00', '09:00', '11:00', '14:00', '16:00', '18:00'],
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
  // Domestic intercity timetables
  'RITCO Express|Muhanga': ['06:00', '07:00', '08:00', '09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00', '17:00'],
  'RITCO Express|Ruhango': ['06:00', '07:30', '09:00', '10:30', '12:00', '13:30', '15:00', '16:30'],
  'RITCO Express|Nyanza': ['06:00', '08:00', '10:00', '12:00', '14:00', '16:00'],
  'RITCO Express|Huye': ['05:30', '07:00', '08:30', '10:00', '11:30', '13:00', '15:00', '17:00'],
  'RITCO Express|Nyamagabe': ['06:00', '08:00', '10:00', '12:00', '14:00'],
  'RITCO Express|Musanze': ['06:00', '07:30', '09:00', '10:30', '12:00', '13:30', '15:00', '16:30', '18:00'],
  'Volcano Express|Muhanga': ['06:30', '08:30', '10:30', '12:30', '14:30', '16:30'],
  'Volcano Express|Ruhango': ['06:30', '08:30', '10:30', '12:30', '14:30'],
  'Volcano Express|Nyanza': ['07:00', '09:00', '11:00', '13:00', '15:00'],
  'Volcano Express|Huye': ['06:00', '08:00', '10:00', '12:00', '14:00', '16:00'],
  'Volcano Express|Nyamagabe': ['07:00', '09:00', '11:00', '14:00'],
  'Volcano Express|Rubavu': ['06:00', '08:00', '10:00', '12:00', '14:00', '16:00', '18:00'],
  'Volcano Express|Rusizi': ['05:30', '07:00', '09:00', '11:00'],
  'Horizon Express|Muhanga': ['07:00', '09:00', '11:00', '14:00', '16:00'],
  'Horizon Express|Ruhango': ['07:00', '09:00', '11:00', '14:00'],
  'Horizon Express|Nyanza': ['07:30', '10:00', '13:00', '16:00'],
  'Horizon Express|Huye': ['06:30', '09:00', '12:00', '15:00', '18:00'],
  'Horizon Express|Nyamagabe': ['07:30', '10:00', '13:00'],
  'Virunga Express|Musanze': ['06:30', '08:00', '09:30', '11:00', '13:00', '15:00', '17:00', '19:00'],
  'Virunga Express|Gicumbi': ['07:00', '09:00', '11:00', '14:00', '16:00', '18:00'],
  'Virunga Express|Rubavu': ['06:30', '09:00', '12:00', '15:00', '17:30'],
  'Muhabura Express|Musanze': ['07:00', '09:00', '11:30', '14:00', '16:30'],
  'Muhabura Express|Rubavu': ['07:00', '10:00', '13:00', '16:00'],
  'Omega Car|Huye': ['07:00', '10:00', '13:00', '16:00'],
};

function routeDepartureTimes(route: { agencyName: string; destination: string }): string[] {
  return (
    OPERATOR_TIMES[`${route.agencyName}|${route.destination}`] ||
    SCHEDULE_BY_DESTINATION[route.destination] ||
    ['07:00', '09:00']
  );
}

export const SEED_ROUTES: SeedRoute[] = [...BASE_ROUTES, ...INTERCITY_ROUTES].map(r => ({
  ...r,
  departureTimes: routeDepartureTimes(r),
}));
