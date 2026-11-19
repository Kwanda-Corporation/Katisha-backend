#!/usr/bin/env node
/**
 * Guarded payout helper for the Katisha production accounting API.
 *
 * What it does:
 *   1. Logs in as a system admin and fetches the payable bookings.
 *   2. Finds a subset of those bookings whose payout amounts sum EXACTLY to
 *      the target amount (default 60,000 RWF).
 *   3. Shows every selected booking and the total.
 *   4. Sends nothing unless you pass --execute AND type the exact confirmation.
 *
 * The accounting API has no "amount" field: it pays the bookings you select.
 * That is why this script solves for a booking subset instead of sending an
 * arbitrary amount.
 *
 * Credentials are read from the environment and are never printed:
 *
 *   KATISHA_ADMIN_IDENTIFIER   admin phone or email used to log in
 *   KATISHA_ADMIN_PASSWORD     admin password
 *   KATISHA_PAYOUT_PIN         the 8-digit payout PIN
 *
 * Optional:
 *   KATISHA_API_BASE_URL       defaults to https://api.katisha.today/api
 *   PAYOUT_AMOUNT              defaults to 60000 (whole RWF)
 *   PAYOUT_PHONE               defaults to 0797401219
 *
 * Usage (PowerShell):
 *   $env:KATISHA_ADMIN_IDENTIFIER="<admin phone or email>"
 *   $env:KATISHA_ADMIN_PASSWORD="<admin password>"
 *   $env:KATISHA_PAYOUT_PIN="<8-digit pin>"
 *   node scripts/payout-60k.mjs                 # dry run, shows selection
 *   node scripts/payout-60k.mjs --execute       # sends after typed confirmation
 *
 * Usage (bash):
 *   KATISHA_ADMIN_IDENTIFIER=... KATISHA_ADMIN_PASSWORD=... \
 *   KATISHA_PAYOUT_PIN=... node scripts/payout-60k.mjs --execute
 *
 * This moves real money. Read the selection before confirming.
 */

import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

const API_BASE = (
  process.env.KATISHA_API_BASE_URL || 'https://api.katisha.today/api'
).replace(/\/+$/, '');

const TARGET_AMOUNT = Number(process.env.PAYOUT_AMOUNT || 60000);
const TARGET_PHONE = (process.env.PAYOUT_PHONE || '0797401219').trim();
const ADMIN_IDENTIFIER = (process.env.KATISHA_ADMIN_IDENTIFIER || '').trim();
const ADMIN_PASSWORD = process.env.KATISHA_ADMIN_PASSWORD || '';
const PAYOUT_PIN = process.env.KATISHA_PAYOUT_PIN || '';
const EXECUTE = process.argv.includes('--execute');

const MAX_REASONABLE_PAYOUT = 500000;

function fail(message) {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

function rwf(value) {
  return `${Math.round(Number(value) || 0).toLocaleString('en-US')} RWF`;
}

async function api(path, { method = 'GET', token, body } = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

  let payload = null;
  try {
    payload = await response.json();
  } catch {
    // The error below includes the status; a non-JSON body is not useful here.
  }

  if (!response.ok || payload?.ok === false) {
    const message =
      payload?.message || `Request failed with HTTP ${response.status}`;
    throw new Error(`${method} ${path}: ${message} (HTTP ${response.status})`);
  }

  return payload;
}

/**
 * 0/1 subset-sum over whole-RWF amounts. Uses an Int32Array of previous sums
 * (target is 60,000 by default, so this is under half a megabyte) and
 * reconstructs the chosen booking indices afterwards.
 */
function findExactSubset(bookings, target) {
  const prevSum = new Int32Array(target + 1).fill(-1);
  const prevIndex = new Int32Array(target + 1).fill(-1);
  prevSum[0] = 0;

  for (let i = 0; i < bookings.length; i++) {
    const amount = bookings[i].amount;
    if (amount <= 0 || amount > target) continue;
    for (let sum = target; sum >= amount; sum--) {
      if (prevSum[sum] === -1 && prevSum[sum - amount] !== -1) {
        prevSum[sum] = sum - amount;
        prevIndex[sum] = i;
      }
    }
    if (prevSum[target] !== -1) break;
  }

  if (prevSum[target] === -1) {
    let closest = -1;
    for (let sum = target; sum >= 0; sum--) {
      if (prevSum[sum] !== -1) {
        closest = sum;
        break;
      }
    }
    return { exact: false, closest, selected: [] };
  }

  const selected = [];
  let sum = target;
  while (sum > 0) {
    const index = prevIndex[sum];
    if (index < 0) throw new Error('Internal selection error');
    selected.push(bookings[index]);
    sum = prevSum[sum];
  }
  return { exact: true, closest: target, selected };
}

function printSelection(selected, target) {
  console.log('\nSelected bookings:');
  console.log('─'.repeat(78));
  for (const booking of selected) {
    const reference = booking.referenceCode || booking.id;
    const date = booking.travelDate
      ? String(booking.travelDate).slice(0, 10)
      : '—';
    const agency = booking.agency || '—';
    const seats = Array.isArray(booking.seats)
      ? booking.seats.join(', ')
      : booking.seats || '—';
    console.log(
      `  ${reference.padEnd(14)} ${rwf(booking.amount).padStart(12)}  ` +
        `${date}  seats: ${seats}  ${agency}`
    );
  }
  console.log('─'.repeat(78));
  console.log(`  ${selected.length} booking(s) · total ${rwf(target)}`);
}

async function main() {
  console.log('Katisha guarded payout');
  console.log(`  API     : ${API_BASE}`);
  console.log(`  amount  : ${rwf(TARGET_AMOUNT)}`);
  console.log(`  phone   : ${TARGET_PHONE}`);
  console.log(`  mode    : ${EXECUTE ? 'EXECUTE (will ask for confirmation)' : 'dry run'}`);

  if (!Number.isInteger(TARGET_AMOUNT) || TARGET_AMOUNT <= 0) {
    fail('PAYOUT_AMOUNT must be a positive whole number of RWF.');
  }
  if (TARGET_AMOUNT > MAX_REASONABLE_PAYOUT) {
    fail(
      `PAYOUT_AMOUNT is above the ${rwf(MAX_REASONABLE_PAYOUT)} safety cap. ` +
        'Raise MAX_REASONABLE_PAYOUT in this script deliberately if that is intended.'
    );
  }
  if (!TARGET_PHONE) fail('PAYOUT_PHONE is required.');
  if (!ADMIN_IDENTIFIER) fail('KATISHA_ADMIN_IDENTIFIER is required (admin phone or email).');
  if (!ADMIN_PASSWORD) fail('KATISHA_ADMIN_PASSWORD is required.');
  if (!PAYOUT_PIN) fail('KATISHA_PAYOUT_PIN is required.');

  // 1. Authenticate.
  const login = await api('/auth/login', {
    method: 'POST',
    body: { identifier: ADMIN_IDENTIFIER, password: ADMIN_PASSWORD },
  });
  const token = login?.data?.accessToken;
  if (!token) fail('Login succeeded but no access token was returned.');
  console.log('  login   : ok');

  // 2. Fetch payable bookings.
  const payable = await api('/accounting/payouts/payable', { token });
  const rawBookings = Array.isArray(payable?.data?.bookings)
    ? payable.data.bookings
    : [];

  const bookings = rawBookings
    .map((booking) => ({
      id: String(booking.id || ''),
      referenceCode: booking.referenceCode,
      amount: Math.round(Number(booking.amount) || 0),
      travelDate: booking.travelDate,
      seats: booking.seats,
      agency: booking.agency,
    }))
    .filter((booking) => booking.id && booking.amount > 0);

  const payableTotal = bookings.reduce((sum, booking) => sum + booking.amount, 0);
  console.log(
    `  payable : ${bookings.length} booking(s), ${rwf(payableTotal)} available`
  );

  if (bookings.length === 0) fail('There are no payable bookings right now.');

  // 3. Solve for an exact subset.
  const result = findExactSubset(bookings, TARGET_AMOUNT);
  if (!result.exact) {
    console.error(
      `\n✖ No combination of payable bookings adds up to exactly ${rwf(TARGET_AMOUNT)}.`
    );
    console.error(
      `  Closest reachable total: ${rwf(result.closest)} ` +
        `(short by ${rwf(TARGET_AMOUNT - result.closest)}).`
    );
    console.error(
      '  Nothing was sent. Adjust PAYOUT_AMOUNT or select bookings manually in the dashboard.\n'
    );
    process.exit(2);
  }

  printSelection(result.selected, TARGET_AMOUNT);

  if (!EXECUTE) {
    console.log('\nDry run only. Nothing was sent.');
    console.log('Re-run with --execute to send after typing the confirmation.\n');
    return;
  }

  // 4. Explicit confirmation.
  const expected = `PAY ${TARGET_AMOUNT} ${TARGET_PHONE}`;
  const rl = createInterface({ input, output });
  let answer = '';
  try {
    answer = (await rl.question(
      `\nThis will send ${rwf(TARGET_AMOUNT)} to ${TARGET_PHONE}.\n` +
        `Type exactly "${expected}" to continue: `
    )).trim();
  } finally {
    rl.close();
  }

  if (answer !== expected) {
    console.log('\nConfirmation did not match. Nothing was sent.\n');
    process.exit(3);
  }

  // 5. Execute.
  console.log('\nSending payout …');
  const executed = await api('/accounting/payouts/execute', {
    method: 'POST',
    token,
    body: {
      bookingIds: result.selected.map((booking) => booking.id),
      phoneNumber: TARGET_PHONE,
      pin: PAYOUT_PIN,
    },
  });

  const data = executed?.data || {};
  console.log('\n✔ Payout submitted');
  console.log(`  batch   : ${data.batchId || '—'}`);
  console.log(`  payout  : ${data.payoutId || '—'}`);
  console.log(`  amount  : ${rwf(data.totalAmount ?? TARGET_AMOUNT)}`);
  console.log(`  bookings: ${data.bookingCount ?? result.selected.length}`);
  console.log(`  phone   : ${data.phoneNumber || TARGET_PHONE}`);
  console.log(`  status  : ${data.status || 'submitted'}\n`);
}

main().catch((error) => {
  console.error(`\n✖ ${error.message || error}\n`);
  process.exit(1);
});
