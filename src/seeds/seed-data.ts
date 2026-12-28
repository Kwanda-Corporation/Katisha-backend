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
  via?: string;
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
  {
    key: 'promoter_enabled',
    value: true,
    description: 'Master switch for the promoter/referral program. When false, new signups are rejected and commission capture is skipped.',
  },
  {
    key: 'promoter_auto_approve',
    value: false,
    description: 'Approve promoter applications immediately instead of queueing them for admin review',
  },
  {
    key: 'promoter_commission_rate',
    value: 25,
    description: 'Promoter commission as a percentage of the booking netSystemFee. Applied rate is frozen onto each commission row.',
  },
  {
    key: 'promoter_min_payout',
    value: 1,
    description: 'Retired. Promoter balances are paid out in full whatever the amount, so this can no longer gate a payout. Kept only so existing rows can be migrated.',
  },
  {
    key: 'promoter_payout_min_days',
    value: 0,
    description: 'Retired. Payouts are no longer held for a refund-protection window; they run automatically as soon as a commission is earned.',
  },
  {
    key: 'promoter_payout_enabled',
    value: true,
    description: 'Master switch for automated promoter payout execution.',
  },
  /* ---- Taxi (intercity) booking rules, all editable in SystemSetting ---- */
  {
    key: 'taxi_max_detour_km',
    value: 2,
    description: 'Taxi: maximum detour (km) allowed between the trip route and a passenger pickup/drop-off for live booking',
  },
  {
    key: 'taxi_accept_window_live_sec',
    value: 600,
    description: 'Taxi: seconds a driver has to accept or reject a live (car-on-the-road) request (10 minutes)',
  },
  {
    key: 'taxi_accept_window_scheduled_sec',
    value: 600,
    description: 'Taxi: seconds a driver has to accept or reject a scheduled request (10 minutes)',
  },
  {
    key: 'taxi_location_stale_sec',
    value: 60,
    description: 'Taxi: driver location older than this many seconds is stale and cannot back a live booking',
  },
  {
    key: 'taxi_commission_rate',
    value: 10,
    description: 'Taxi: Katisha commission as a percentage of the taxi fare (driver receives the rest)',
  },
  {
    key: 'taxi_auto_complete_radius_m',
    value: 250,
    description: 'Taxi: a started ride auto-completes when the shared car location is within this many metres of the passenger destination',
  },
  {
    key: 'taxi_free_cancel_before_min',
    value: 60,
    description: 'Taxi: scheduled trips can be cancelled for a refund up to this many minutes before pickup',
  },
  {
    key: 'taxi_driver_arrival_wait_min',
    value: 10,
    description: 'Taxi: how long the driver waits at the pickup point before a passenger can be marked as a no-show',
  },
];

/** Announcements shown in the website top banner; the latest active one wins. */
export const SEED_ANNOUNCEMENTS: {
  title: string;
  message: string;
  titles: Record<'en' | 'kin' | 'sw' | 'fr', string>;
  messages: Record<'en' | 'kin' | 'sw' | 'fr', string>;
  active: boolean;
}[] = [
  {
    title: 'Welcome to Katisha',
    message: 'Book your bus tickets online in seconds — now with mobile money payments.',
    titles: {
      en: 'Welcome to Katisha',
      kin: 'Murakaza neza ku Katisha',
      sw: 'Karibu Katisha',
      fr: 'Bienvenue sur Katisha',
    },
    messages: {
      en: 'Book your bus tickets online in seconds — now with mobile money payments.',
      kin: 'Tumiza iburuza ryawe kuri interineti mu gihe gito — ubu duheweje amafaranga kuri selulaire.',
      sw: 'Weka tiketi za basi mtandaoni kwa sekunde chache — sasa kwa malipo ya simu.',
      fr: 'Réservez vos billets de bus en ligne en quelques secondes — désormais avec les paiements mobiles.',
    },
    active: true,
  },
];

export const SEED_AGENCIES: SeedAgency[] = [
  {
    name: 'Jaguar Express',
    email: 'info@jagularexpress.rw',
    phone: '+250788100020',
    address: 'Nyabugogo Bus Terminal, Kigali',
    provinces: ['Kigali'],
    accountNumber: '250788000020',
    accountType: 'mom',
    accountName: 'Jaguar Express Ltd',
  },
  {
    name: 'Simba Coaches',
    email: 'info@simbaexpress.rw',
    phone: '+250788100021',
    address: 'Nyabugogo Bus Terminal, Kigali',
    provinces: ['Kigali'],
    accountNumber: '250788000021',
    accountType: 'mom',
    accountName: 'Simba Coaches Ltd',
  },
  {
    name: 'Trinity Express',
    email: 'info@trinityexpress.rw',
    phone: '+250788100022',
    address: 'Nyabugogo Bus Terminal, Kigali',
    provinces: ['Kigali'],
    accountNumber: '250788000022',
    accountType: 'airtel',
    accountName: 'Trinity Transporters & Distributors Co. Ltd',
  },
  {
    name: 'Taqwa Classic Coaches',
    email: 'info@taqwaclassic.rw',
    phone: '+250788100023',
    address: 'Nyabugogo Bus Terminal, Kigali',
    provinces: ['Kigali'],
    accountNumber: '250788000023',
    accountType: 'mom',
    accountName: 'Taqwa Classic Coaches Ltd',
  },
];

function SE(names: string[], prices: number[], countries: string[]): SeedStop[] {
  return names.map((name, i) => ({ name, order: i, price: prices[i] ?? 0, country: countries[i] }));
}

const PRODUCTION_ROUTES: SeedRoute[] = [
  // ════════════════════════════════════════════════════════════════
  // JAGUAR EXPRESS
  // ════════════════════════════════════════════════════════════════
  {
    agencyName: 'Jaguar Express',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Kampala',
    price: 35000,
    stops: SE(['Kigali', 'Kampala'], [0, 35000], ['Rwanda', 'Uganda']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Uganda'],
    estimatedDuration: '9h 00m',
    departureTimes: ['04:30', '15:00', '18:00', '20:00'],
  },

  // ════════════════════════════════════════════════════════════════
  // SIMBA COACHES
  // ════════════════════════════════════════════════════════════════
  {
    agencyName: 'Simba Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Nairobi',
    price: 60000,
    stops: SE(['Kigali', 'Nairobi'], [0, 60000], ['Rwanda', 'Kenya']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Kenya'],
    estimatedDuration: '14h 00m',
    departureTimes: ['17:00'],
  },
  {
    agencyName: 'Simba Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Nakuru',
    price: 55000,
    stops: SE(['Kigali', 'Nakuru'], [0, 55000], ['Rwanda', 'Kenya']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Kenya'],
    estimatedDuration: '12h 00m',
    departureTimes: ['17:00'],
  },
  {
    agencyName: 'Simba Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Kisumu',
    price: 50000,
    stops: SE(['Kigali', 'Kisumu'], [0, 50000], ['Rwanda', 'Kenya']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Kenya'],
    estimatedDuration: '11h 00m',
    departureTimes: ['17:00'],
  },
  {
    agencyName: 'Simba Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Busia',
    price: 45000,
    stops: SE(['Kigali', 'Busia'], [0, 45000], ['Rwanda', 'Kenya']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Kenya'],
    estimatedDuration: '10h 00m',
    departureTimes: ['17:00'],
  },
  {
    agencyName: 'Simba Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Jinja',
    price: 38000,
    stops: SE(['Kigali', 'Jinja'], [0, 38000], ['Rwanda', 'Uganda']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Uganda'],
    estimatedDuration: '8h 00m',
    departureTimes: ['17:00'],
  },
  {
    agencyName: 'Simba Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Kampala',
    price: 35000,
    stops: SE(['Kigali', 'Kampala'], [0, 35000], ['Rwanda', 'Uganda']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Uganda'],
    estimatedDuration: '9h 00m',
    departureTimes: ['17:00'],
  },
  {
    agencyName: 'Simba Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Mbarara',
    price: 25000,
    stops: SE(['Kigali', 'Mbarara'], [0, 25000], ['Rwanda', 'Uganda']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Uganda'],
    estimatedDuration: '6h 00m',
    departureTimes: ['17:00'],
  },
  {
    agencyName: 'Simba Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Ntugamo',
    price: 20000,
    stops: SE(['Kigali', 'Ntugamo'], [0, 20000], ['Rwanda', 'Uganda']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Uganda'],
    estimatedDuration: '5h 00m',
    departureTimes: ['17:00'],
  },

  // ════════════════════════════════════════════════════════════════
  // TRINITY EXPRESS
  // ════════════════════════════════════════════════════════════════
  {
    agencyName: 'Trinity Express',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Nairobi',
    price: 75000,
    stops: SE(['Kigali', 'Nairobi'], [0, 75000], ['Rwanda', 'Kenya']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Kenya'],
    estimatedDuration: '14h 00m',
    departureTimes: ['14:00'],
  },
  {
    agencyName: 'Trinity Express',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Kampala',
    via: 'Gatuna',
    price: 38000,
    stops: SE(['Kigali', 'Gatuna', 'Kampala'], [0, 8000, 38000], ['Rwanda', 'Rwanda', 'Uganda']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Uganda'],
    estimatedDuration: '9h 00m',
    departureTimes: ['09:00', '19:00', '20:00', '21:00'],
  },
  {
    agencyName: 'Trinity Express',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Kampala',
    via: 'Kagitumba',
    price: 38000,
    stops: SE(['Kigali', 'Kagitumba', 'Kampala'], [0, 8000, 38000], ['Rwanda', 'Rwanda', 'Uganda']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Uganda'],
    estimatedDuration: '9h 00m',
    departureTimes: ['15:00'],
  },
  {
    agencyName: 'Trinity Express',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Busia',
    price: 55000,
    stops: SE(['Kigali', 'Busia'], [0, 55000], ['Rwanda', 'Uganda']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Uganda'],
    estimatedDuration: '12h 00m',
    departureTimes: ['09:00', '15:00', '19:00', '20:00', '21:00'],
  },
  {
    agencyName: 'Trinity Express',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Mbarara',
    price: 25000,
    stops: SE(['Kigali', 'Mbarara'], [0, 25000], ['Rwanda', 'Uganda']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Uganda'],
    estimatedDuration: '7h 00m',
    departureTimes: ['09:00', '15:00', '19:00', '20:00', '21:00'],
  },

  // ════════════════════════════════════════════════════════════════
  // TAQWA CLASSIC COACHES — Tanzania
  // ════════════════════════════════════════════════════════════════
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Dar es Salaam',
    price: 80000,
    stops: SE(['Kigali', 'Dar es Salaam'], [0, 80000], ['Rwanda', 'Tanzania']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Tanzania'],
    estimatedDuration: '26h 00m',
    departureTimes: ['14:30'],
  },
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Morogoro',
    price: 80000,
    stops: SE(['Kigali', 'Morogoro'], [0, 80000], ['Rwanda', 'Tanzania']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Tanzania'],
    estimatedDuration: '22h 00m',
    departureTimes: ['14:30'],
  },
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Dodoma',
    price: 70000,
    stops: SE(['Kigali', 'Dodoma'], [0, 70000], ['Rwanda', 'Tanzania']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Tanzania'],
    estimatedDuration: '20h 00m',
    departureTimes: ['14:30'],
  },
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Tunduma',
    price: 150000,
    stops: SE(['Kigali', 'Tunduma'], [0, 150000], ['Rwanda', 'Tanzania']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Tanzania'],
    estimatedDuration: '28h 00m',
    departureTimes: ['14:30'],
  },
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Mbeya',
    price: 140000,
    stops: SE(['Kigali', 'Mbeya'], [0, 140000], ['Rwanda', 'Tanzania']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Tanzania'],
    estimatedDuration: '26h 00m',
    departureTimes: ['14:30'],
  },
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Sumbawanga',
    price: 140000,
    stops: SE(['Kigali', 'Sumbawanga'], [0, 140000], ['Rwanda', 'Tanzania']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Tanzania'],
    estimatedDuration: '24h 00m',
    departureTimes: ['14:30'],
  },
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Moshi',
    price: 70000,
    stops: SE(['Kigali', 'Moshi'], [0, 70000], ['Rwanda', 'Tanzania']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Tanzania'],
    estimatedDuration: '10h 00m',
    departureTimes: ['14:30'],
  },
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Arusha',
    price: 65000,
    stops: SE(['Kigali', 'Arusha'], [0, 65000], ['Rwanda', 'Tanzania']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Tanzania'],
    estimatedDuration: '9h 00m',
    departureTimes: ['14:30'],
  },
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Manyoni',
    price: 55000,
    stops: SE(['Kigali', 'Manyoni'], [0, 55000], ['Rwanda', 'Tanzania']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Tanzania'],
    estimatedDuration: '16h 00m',
    departureTimes: ['14:30'],
  },
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Singida',
    price: 55000,
    stops: SE(['Kigali', 'Singida'], [0, 55000], ['Rwanda', 'Tanzania']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Tanzania'],
    estimatedDuration: '18h 00m',
    departureTimes: ['14:30'],
  },
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Bukoba',
    price: 42000,
    stops: SE(['Kigali', 'Bukoba'], [0, 42000], ['Rwanda', 'Tanzania']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Tanzania'],
    estimatedDuration: '10h 00m',
    departureTimes: ['14:30'],
  },
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Kigoma',
    price: 50000,
    stops: SE(['Kigali', 'Kigoma'], [0, 50000], ['Rwanda', 'Tanzania']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Tanzania'],
    estimatedDuration: '14h 00m',
    departureTimes: ['14:30'],
  },
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Kabanga',
    price: 50000,
    stops: SE(['Kigali', 'Kabanga'], [0, 50000], ['Rwanda', 'Tanzania']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Tanzania'],
    estimatedDuration: '12h 00m',
    departureTimes: ['14:30'],
  },
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Kahama',
    price: 35000,
    stops: SE(['Kigali', 'Kahama'], [0, 35000], ['Rwanda', 'Tanzania']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Tanzania'],
    estimatedDuration: '14h 00m',
    departureTimes: ['14:30'],
  },
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Shinyanga',
    price: 35000,
    stops: SE(['Kigali', 'Shinyanga'], [0, 35000], ['Rwanda', 'Tanzania']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Tanzania'],
    estimatedDuration: '16h 00m',
    departureTimes: ['14:30'],
  },
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Iringa',
    price: 130000,
    stops: SE(['Kigali', 'Iringa'], [0, 130000], ['Rwanda', 'Tanzania']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Tanzania'],
    estimatedDuration: '22h 00m',
    departureTimes: ['14:30'],
  },
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Mwanza',
    price: 42000,
    stops: SE(['Kigali', 'Mwanza'], [0, 42000], ['Rwanda', 'Tanzania']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Tanzania'],
    estimatedDuration: '18h 00m',
    departureTimes: ['14:30'],
  },
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Nzega',
    price: 32000,
    stops: SE(['Kigali', 'Nzega'], [0, 32000], ['Rwanda', 'Tanzania']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Tanzania'],
    estimatedDuration: '14h 00m',
    departureTimes: ['14:30'],
  },
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Tabora',
    price: 50000,
    stops: SE(['Kigali', 'Tabora'], [0, 50000], ['Rwanda', 'Tanzania']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Tanzania'],
    estimatedDuration: '16h 00m',
    departureTimes: ['14:30'],
  },

  // ════════════════════════════════════════════════════════════════
  // TAQWA CLASSIC COACHES — Zambia
  // ════════════════════════════════════════════════════════════════
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Lusaka',
    price: 190000,
    stops: SE(['Kigali', 'Lusaka'], [0, 190000], ['Rwanda', 'Zambia']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Zambia'],
    estimatedDuration: '30h 00m',
    departureTimes: ['14:30'],
  },

  // ════════════════════════════════════════════════════════════════
  // TAQWA CLASSIC COACHES — Malawi
  // ════════════════════════════════════════════════════════════════
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Lilongwe',
    price: 190000,
    stops: SE(['Kigali', 'Lilongwe'], [0, 190000], ['Rwanda', 'Malawi']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Malawi'],
    estimatedDuration: '28h 00m',
    departureTimes: ['14:30'],
  },

  // ════════════════════════════════════════════════════════════════
  // TAQWA CLASSIC COACHES — Malawi/Tanzania border
  // ════════════════════════════════════════════════════════════════
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Kasumuru Border',
    price: 150000,
    stops: SE(['Kigali', 'Kasumuru Border'], [0, 150000], ['Rwanda', 'Malawi']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Malawi'],
    estimatedDuration: '22h 00m',
    departureTimes: ['14:30'],
  },

  // ════════════════════════════════════════════════════════════════
  // TAQWA CLASSIC COACHES — Mozambique
  // ════════════════════════════════════════════════════════════════
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Nampula',
    price: 300000,
    stops: SE(['Kigali', 'Nampula'], [0, 300000], ['Rwanda', 'Mozambique']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Mozambique'],
    estimatedDuration: '36h 00m',
    departureTimes: ['14:30'],
  },

  // ════════════════════════════════════════════════════════════════
  // TAQWA CLASSIC COACHES — South Africa
  // ════════════════════════════════════════════════════════════════
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Johannesburg',
    price: 380000,
    stops: SE(['Kigali', 'Johannesburg'], [0, 380000], ['Rwanda', 'South Africa']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'South Africa'],
    estimatedDuration: '48h 00m',
    departureTimes: ['14:30'],
  },

  // ════════════════════════════════════════════════════════════════
  // TAQWA CLASSIC COACHES — Zimbabwe
  // ════════════════════════════════════════════════════════════════
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Bulawayo',
    price: 260000,
    stops: SE(['Kigali', 'Bulawayo'], [0, 260000], ['Rwanda', 'Zimbabwe']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Zimbabwe'],
    estimatedDuration: '36h 00m',
    departureTimes: ['14:30'],
  },
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Harare',
    price: 240000,
    stops: SE(['Kigali', 'Harare'], [0, 240000], ['Rwanda', 'Zimbabwe']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Zimbabwe'],
    estimatedDuration: '34h 00m',
    departureTimes: ['14:30'],
  },

  // ════════════════════════════════════════════════════════════════
  // TAQWA CLASSIC COACHES — Other regional routes
  // ════════════════════════════════════════════════════════════════
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Mutambashwala',
    price: 185000,
    stops: SE(['Kigali', 'Mutambashwala'], [0, 185000], ['Rwanda', 'Zambia']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'Zambia'],
    estimatedDuration: '28h 00m',
    departureTimes: ['14:30'],
  },
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Lubumbashi',
    price: 240000,
    stops: SE(['Kigali', 'Lubumbashi'], [0, 240000], ['Rwanda', 'DR Congo']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'DR Congo'],
    estimatedDuration: '32h 00m',
    departureTimes: ['14:30'],
  },
  {
    agencyName: 'Taqwa Classic Coaches',
    type: 'east_africa',
    origin: 'Kigali',
    destination: 'Kasumbalesa',
    price: 230000,
    stops: SE(['Kigali', 'Kasumbalesa'], [0, 230000], ['Rwanda', 'DR Congo']),
    provinces: ['Kigali'],
    countries: ['Rwanda', 'DR Congo'],
    estimatedDuration: '30h 00m',
    departureTimes: ['14:30'],
  },
];

export const SEED_ROUTES: SeedRoute[] = PRODUCTION_ROUTES;
