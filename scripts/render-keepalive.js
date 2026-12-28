#!/usr/bin/env node
/**
 * Keeps a free Render web service warm.
 *
 * Render's Free instance type spins down after ~15 minutes without incoming
 * traffic, and the next request then waits 30-60 s for a cold start. This
 * script calls GET /health every 4 minutes (well inside the idle window) so
 * the test API is already awake when a phone opens the app.
 *
 * Usage:
 *   node scripts/render-keepalive.js https://<service>.onrender.com
 *   RENDER_URL=https://<service>.onrender.com node scripts/render-keepalive.js
 *   node scripts/render-keepalive.js https://<service>.onrender.com --once
 *
 * Optional env:
 *   KEEPALIVE_INTERVAL_MS   default 240000 (4 minutes, minimum 60000)
 *   KEEPALIVE_TIMEOUT_MS    default 90000  (allows for a cold start)
 *
 * If a ping fails it retries after 60 s until the service answers. Only uses
 * Node's built-in fetch (Node 18+); no dependencies.
 */
const rawArg = process.argv.find(
  (arg) => !arg.startsWith('--') && /^https?:\/\//i.test(arg),
);
const base = (rawArg || process.env.RENDER_URL || '').trim().replace(/\/+$/, '');
if (!base) {
  console.error(
    'Missing Render URL.\nUsage: node scripts/render-keepalive.js https://<service>.onrender.com',
  );
  process.exit(1);
}

const healthUrl = base.endsWith('/health') ? base : `${base}/health`;
const once = process.argv.includes('--once');
const intervalMs = Math.max(
  60_000,
  Number(process.env.KEEPALIVE_INTERVAL_MS) || 4 * 60 * 1000,
);
const timeoutMs = Number(process.env.KEEPALIVE_TIMEOUT_MS) || 90_000;
const retryMs = 60_000;
let stopping = false;

async function ping() {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `${healthUrl}${healthUrl.includes('?') ? '&' : '?'}_=${Date.now()}`;
    const res = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: { 'User-Agent': 'katisha-render-keepalive/1.0' },
    });
    const body = (await res.text().catch(() => '')).slice(0, 80).replace(/\s+/g, ' ');
    console.log(
      `[keepalive] ${new Date().toISOString()} ${res.status} ${Date.now() - started}ms ${body}`,
    );
    return res.ok;
  } catch (err) {
    const reason = err?.name === 'AbortError' ? `timeout after ${timeoutMs}ms` : err?.message || String(err);
    console.log(`[keepalive] ${new Date().toISOString()} FAILED ${Date.now() - started}ms ${reason}`);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function loop() {
  console.log(
    `[keepalive] pinging ${healthUrl} every ${Math.round(intervalMs / 1000)}s (Ctrl+C to stop)`,
  );
  let ok = await ping();
  if (once) {
    process.exit(ok ? 0 : 1);
  }
  const next = () => {
    if (stopping) return;
    setTimeout(async () => {
      if (stopping) return;
      ok = await ping();
      next();
    }, ok ? intervalMs : retryMs);
  };
  next();
}

process.on('SIGINT', () => {
  stopping = true;
  console.log('\n[keepalive] stopped');
  process.exit(0);
});
process.on('SIGTERM', () => {
  stopping = true;
  process.exit(0);
});

loop();
