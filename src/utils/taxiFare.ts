/**
 * Taxi fare engine (RWF, whole francs).
 *
 * The price published on a trip is what the passenger pays:
 *  - shared trip:  unit price per seat  × number of passengers
 *  - private trip: the whole-vehicle price (the car is exclusive)
 *
 * Katisha earns a commission (percentage of the fare, configurable via the
 * `taxi_commission_rate` setting, default 10%). The driver's net earning is the
 * fare minus that commission. No extra service fee is added on top of the
 * advertised price for taxis.
 */

export interface TaxiFareInput {
  tripType: 'shared' | 'private';
  /** Price per seat for shared trips; fallback for private when no privatePrice. */
  unitPrice: number;
  /** Whole-vehicle price for private trips. */
  privatePrice?: number;
  passengers: number;
  /** Commission percentage (0–100). */
  commissionRatePct?: number;
}

export interface TaxiFareBreakdown {
  unitPrice: number;
  passengers: number;
  /** Passenger fare before commission — also the amount the passenger pays. */
  rideFare: number;
  total: number;
  currency: 'RWF';
  commissionRatePct: number;
  commission: number;
  driverNet: number;
}

export const DEFAULT_TAXI_COMMISSION_RATE_PCT = 10;

function roundRwf(value: number): number {
  return Math.floor((Number(value) || 0) + 0.5);
}

export function normalizeCommissionRatePct(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100) return DEFAULT_TAXI_COMMISSION_RATE_PCT;
  return n;
}

export function quoteTaxiFare(input: TaxiFareInput): TaxiFareBreakdown {
  const passengers = Math.floor(Number(input.passengers));
  if (!Number.isFinite(passengers) || passengers < 1) {
    throw new Error('At least one passenger is required');
  }

  const unitPrice = Number(input.unitPrice);
  if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
    throw new Error('A positive unit price is required');
  }

  const commissionRatePct = normalizeCommissionRatePct(
    input.commissionRatePct === undefined
      ? DEFAULT_TAXI_COMMISSION_RATE_PCT
      : input.commissionRatePct,
  );

  let rideFare: number;
  if (input.tripType === 'private') {
    const privatePrice = Number(input.privatePrice);
    if (!Number.isFinite(privatePrice) || privatePrice <= 0) {
      throw new Error('A positive private (whole vehicle) price is required');
    }
    rideFare = roundRwf(privatePrice);
  } else {
    rideFare = roundRwf(unitPrice * passengers);
  }

  const commission = roundRwf((rideFare * commissionRatePct) / 100);
  const driverNet = rideFare - commission;

  return {
    unitPrice: roundRwf(unitPrice),
    passengers,
    rideFare,
    total: rideFare,
    currency: 'RWF',
    commissionRatePct,
    commission,
    driverNet,
  };
}
