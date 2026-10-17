import { sweepExpiredHolds } from './SeatService';

/**
 * Periodically releases seats whose checkout hold has expired, so a passenger
 * who abandons checkout never leaves seats stuck. Runs every 60s — short enough
 * that a 5-minute hold feels responsive, cheap enough to be negligible.
 */
const SWEEP_INTERVAL_MS = 60_000;

let timer: NodeJS.Timeout | null = null;

async function tick() {
  try {
    const swept = await sweepExpiredHolds();
    if (swept.length) {
      const total = swept.reduce((n, r) => n + r.seats.length, 0);
      console.log(`[SeatHold] Released ${total} expired hold(s) across ${swept.length} trip(s)`);
    }
  } catch (err) {
    console.error('[SeatHold] Sweep failed:', err);
  }
}

export function startSeatHoldCleanup() {
  if (timer) return;
  timer = setInterval(() => void tick(), SWEEP_INTERVAL_MS);
  if (typeof timer.unref === 'function') timer.unref();
  console.log('[SeatHold] Cleanup started (every 60s)');
}

export function stopSeatHoldCleanup() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
