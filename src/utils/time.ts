export function getKigaliDateStr(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Kigali',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  return `${parts.find(p => p.type === 'year')?.value}-${parts.find(p => p.type === 'month')?.value}-${parts.find(p => p.type === 'day')?.value}`;
}

export function getKigaliTimeMinutes(date: Date = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Kigali',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const hour = Number(parts.find(p => p.type === 'hour')?.value) % 24;
  const minute = Number(parts.find(p => p.type === 'minute')?.value);
  return hour * 60 + minute;
}

// Earliest selectable departure minute for a given travel date.
// Future dates always start at 05:00. For today's date, the 05:00/06:00
// floor depends on the current Kigali time and already-passed slots are hidden.
export function getMinDepartureMinutes(travelDate?: string | Date, now: Date = new Date()): number {
  if (travelDate) {
    const dateStr = travelDate instanceof Date ? getKigaliDateStr(travelDate) : String(travelDate).slice(0, 10);
    if (dateStr !== getKigaliDateStr(now)) return 5 * 60;
  }
  const floor = getKigaliTimeMinutes(now) < 7 * 60 ? 5 * 60 : 6 * 60;
  return Math.max(floor, getKigaliTimeMinutes(now));
}

export function getKigaliTomorrowStr(date: Date = new Date()): string {
  const tomorrow = new Date(`${getKigaliDateStr(date)}T00:00:00`);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
}

export const INTERCITY_CURFEW_START_MIN = 21 * 60 + 30;
export const INTERCITY_CURFEW_END_MIN = 4 * 60;
export const INTERCITY_ADVANCE_MINUTES = 3 * 60;

export function isInIntercityCurfew(time: string): boolean {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(time));
  if (!match) return false;
  const minutes = Number(match[1]) * 60 + Number(match[2]);
  return minutes >= INTERCITY_CURFEW_START_MIN || minutes < INTERCITY_CURFEW_END_MIN;
}

export function intercityDateTimeError(
  travelDate: string | undefined,
  travelTime: string | undefined,
  now: Date = new Date()
): string | null {
  if (!travelDate || !travelTime) return 'Missing travel date or departure time.';
  if (isInIntercityCurfew(travelTime)) {
    return 'Intercity departures are unavailable between 21:30 and 04:00. Please choose another departure time.';
  }
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(travelTime));
  if (!match) return 'Invalid departure time.';
  if (String(travelDate).slice(0, 10) !== getKigaliDateStr(now)) return null;
  const departureMinutes = Number(match[1]) * 60 + Number(match[2]);
  if (departureMinutes < getKigaliTimeMinutes(now) + INTERCITY_ADVANCE_MINUTES) {
    return 'Same-day intercity departures must be booked at least 3 hours in advance.';
  }
  return null;
}
