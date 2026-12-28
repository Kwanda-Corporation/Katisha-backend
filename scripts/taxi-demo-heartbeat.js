/**
 * Keeps the demo taxi drivers "online": logs in as each demo driver once and
 * posts each live trip's location every 10 seconds so the seeded cars stay
 * eligible for live booking (a location older than 60 s is stale by design).
 *
 * Run alongside `npm run dev` and scripts/seed-taxi-demo.js:
 *   node scripts/taxi-demo-heartbeat.js
 */
const API = process.env.TAXI_DEMO_API || 'http://127.0.0.1:5001/api';
const PASSWORD = 'Demo1234!';
const DRIVERS = ['demo_driver1', 'demo_driver2', 'demo_driver3'];
const INTERVAL_MS = 10_000;

// Tokens are kept between cycles so the heartbeat does not hit the login rate
// limit (20 logins / 15 min). A failed login backs off for a minute per driver
// so a rate-limited login is never hammered.
const tokens = new Map();
const loginBlockedUntil = new Map();

async function call(method, endpoint, token, body, { quiet = false } = {}) {
  const res = await fetch(`${API}${endpoint}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`${method} ${endpoint} → ${res.status} ${json.message || ''}`);
    err.status = res.status;
    if (!quiet) throw err;
    return null;
  }
  return json.data;
}

async function tokenFor(username, { force = false } = {}) {
  if (!force && tokens.has(username)) return tokens.get(username);
  const blocked = loginBlockedUntil.get(username) || 0;
  if (Date.now() < blocked) return null;
  const login = await call('POST', '/auth/login', null, { identifier: username, password: PASSWORD }, { quiet: true });
  if (!login?.accessToken) {
    loginBlockedUntil.set(username, Date.now() + 60_000);
    return null;
  }
  loginBlockedUntil.delete(username);
  tokens.set(username, login.accessToken);
  return login.accessToken;
}

async function authed(username, method, endpoint, body) {
  let token = await tokenFor(username);
  if (!token) return null;
  let data = await call(method, endpoint, token, body, { quiet: true });
  if (data === null) {
    // Token may have expired: log in again once.
    tokens.delete(username);
    token = await tokenFor(username, { force: true });
    if (!token) return null;
    data = await call(method, endpoint, token, body, { quiet: true });
  }
  return data;
}

async function heartbeat() {
  for (const username of DRIVERS) {
    try {
      let tripsRes = await authed(username, 'GET', '/taxi/driver/trips');
      let trips = tripsRes?.trips || [];
      if (trips.length === 0) {
        // The demo data was re-seeded: the cached token still verifies but its
        // user no longer owns any trips, so log in fresh once.
        tokens.delete(username);
        tripsRes = await authed(username, 'GET', '/taxi/driver/trips');
        trips = tripsRes?.trips || [];
      }
      for (const trip of trips) {
        if (trip.status !== 'boarding' && trip.status !== 'in_progress') continue;
        const origin = trip.route?.origin?.coordinates || [30.0533, -1.9379];
        await authed(username, 'POST', `/taxi/driver/trips/${trip._id}/location`, {
          lng: origin[0],
          lat: origin[1],
          heading: 180,
          speedKmh: 20,
        });
      }
    } catch (err) {
      console.warn(`[heartbeat] ${username}: ${err.message}`);
    }
  }
}

console.log(`[heartbeat] keeping demo taxi locations fresh every ${INTERVAL_MS / 1000}s (${API})`);
heartbeat();
setInterval(heartbeat, INTERVAL_MS);
