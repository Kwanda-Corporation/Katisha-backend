import axios from 'axios';
import { v4 as uuidv4 } from 'uuid';
import { env } from '../config/env';

/**
 * PRODUCTION pawaPay deposit test.
 *
 * Goal: prove the platform is NOT broken when a customer has no balance.
 * pawaPay pushes the USSD payment prompt to the payer's phone the moment a
 * deposit is ACCEPTED/SUBMITTED — the payer's wallet balance is only checked
 * AFTER they enter their PIN. So an ACCEPTED deposit == the prompt appeared on
 * the phone, even for an empty wallet.
 *
 * Usage:
 *   NODE_ENV=production npx ts-node-dev --transpile-only src/scripts/test-prod-deposit-prompt.ts
 *
 * Optional args:  --phone 2507XXXXXXXX   (default 250793216191)
 *                 --providers mom,airtel  (default "mom,airtel")
 *                 --amount 200            (default 200)
 */

const toMsisdn = (phone: string): string => phone.replace(/[^0-9]/g, '').replace(/^0+/, '');

function arg(name: string, fallback: string): string {
  const idx = process.argv.indexOf(`--${name}`);
  return idx > -1 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const PROVIDER_MAP: Record<string, string> = {
  mom: 'MTN_MOMO_RWA',
  airtel: 'AIRTEL_RWA',
};

async function main() {
  if (env.paymentEnv !== 'production') {
    console.warn('⚠ PAYMENT_ENV is not "production" — refusing to send a real deposit.');
    console.warn('  Re-run with NODE_ENV=production so .env.production is loaded.');
    process.exit(1);
  }
  if (!env.pawapay.productionToken) {
    console.error('✖ PAWAPAY_PRODUCTION_TOKEN is missing from the loaded env.');
    process.exit(1);
  }

  const phone = toMsisdn(arg('phone', '250793216191'));
  const providers = arg('providers', 'mom,airtel').split(',').map((p) => p.trim()).filter(Boolean);
  const amount = parseInt(arg('amount', '200'), 10) || 200;

  console.log('══════════════════════════════════════════════════');
  console.log('  PRODUCTION PAWAPAY DEPOSIT PROMPT TEST');
  console.log(`  Base URL : ${env.pawapay.productionBaseUrl}`);
  console.log(`  Phone    : ${phone}`);
  console.log(`  Amount   : ${amount} RWF  (per provider)`);
  console.log(`  Providers: ${providers.join(', ')}`);
  console.log('  ⚠ REAL MONEY FLOW — if the phone HAS balance and you enter');
  console.log('    your PIN, the amount WILL be debited.');
  console.log('══════════════════════════════════════════════════');

  const http = axios.create({
    baseURL: env.pawapay.productionBaseUrl,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env.pawapay.productionToken}`,
    },
    timeout: 30000,
  });

  // ── 0. Token sanity ──
  console.log('\n[0] GET /v2/active-conf (token + account config) ...');
  try {
    const res = await http.get('/v2/active-conf');
    const rwanda = res.data?.countries?.find((c: any) => c.country === 'RWA');
    console.log('  ✓ Company:', res.data?.companyName);
    console.log('  ✓ Rwanda providers:', rwanda?.providers?.map((p: any) => p.provider).join(', ') || 'none');
  } catch (e: any) {
    console.log('  ✖ Failed:', e.response?.status, JSON.stringify(e.response?.data) || e.message);
    if (e.response?.status === 401 || e.response?.status === 403) {
      console.log('  ✖ PRODUCTION TOKEN REJECTED — aborting.');
      process.exit(1);
    }
  }

  const results: Array<{ provider: string; depositId: string; initStatus: string }> = [];

  for (const providerKey of providers) {
    const provider = PROVIDER_MAP[providerKey];
    if (!provider) {
      console.log(`\n✖ Unknown provider "${providerKey}" (known: mom, airtel).`);
      continue;
    }

    const depositId = uuidv4();
    console.log(`\n──────────────────────────────────────────────`);
    console.log(`[${providerKey}] POST /v2/deposits depositId=${depositId}`);
    console.log(`    payer: ${phone} (${provider}) amount=${amount} RWF`);

    try {
      const res = await http.post('/v2/deposits', {
        depositId,
        amount: String(amount),
        currency: 'RWF',
        payer: { type: 'MMO', accountDetails: { phoneNumber: phone, provider } },
        customerMessage: 'Katisha Bus Ticket',
        metadata: [{ bookingId: 'PROD-PROMPT-TEST' }],
      });

      const initStatus = res.data?.status || '?';
      console.log('  ✓ Initiation response:', JSON.stringify(res.data, null, 2));

      if (['ACCEPTED', 'SUBMITTED'].includes(initStatus)) {
        console.log(`  ✔ DEPOSIT ${initStatus} → USSD payment prompt pushed to ${phone}.`);
        console.log(`    Have the phone holder check their screen NOW — the prompt appears even`);
        console.log(`    with zero balance. If they enter their PIN with no funds, the operator`);
        console.log(`    rejects it (INSUFFICIENT_FUNDS) — that is NOT a platform failure.`);
      } else if (initStatus === 'REJECTED' || res.data?.failureReason) {
        console.log('  ✖ Deposit REJECTED at initiation — prompt will NOT appear. This IS a');
        console.log('    platform/payload issue worth fixing:');
        console.log('    ', JSON.stringify(res.data?.failureReason || res.data, null, 2));
      }

      results.push({ provider: providerKey, depositId, initStatus });
    } catch (e: any) {
      console.log('  ✖ Deposit call failed:', e.response?.status, JSON.stringify(e.response?.data) || e.message);
      console.log('    If pawaPay rejected the payload, the prompt is never pushed. Compare this');
      console.log('    payload to what PaymentService.initiateCollection sends.');
    }
  }

  // ── Poll the initiated deposits to show their final state ──
  if (results.length > 0) {
    console.log('\n══════════════════════════════════════════════════');
    console.log('  POLLING DEPOSIT STATUS (up to ~90s)');
    console.log('  Watch for: COMPLETED (paid) vs FAILED (insufficient funds / not approved)');
    console.log('══════════════════════════════════════════════════');
    for (let i = 0; i < 9; i++) {
      await new Promise((r) => setTimeout(r, 10000));
      for (const r of results) {
        try {
          const res = await http.get(`/v2/deposits/${r.depositId}`);
          const inner = res.data?.data?.status || res.data?.status || 'NOT_FOUND';
          const reason = res.data?.data?.failureReason
            ? ` (${res.data.data.failureReason.failureCode || ''} ${res.data.data.failureReason.failureMessage || ''})`
            : '';
          console.log(`  [${r.provider}] attempt ${i + 1}: ${inner}${reason}`);
          if (['COMPLETED', 'FAILED', 'REJECTED', 'EXPIRED', 'NOT_FOUND'].includes(inner)) {
            r.initStatus = inner;
          }
        } catch (e: any) {
          console.log(`  [${r.provider}] poll error:`, e.response?.status, e.message);
        }
      }
      if (results.every((r) => ['COMPLETED', 'FAILED', 'REJECTED', 'EXPIRED', 'NOT_FOUND'].includes(r.initStatus))) {
        break;
      }
    }
  }

  console.log('\n══════════════════════════════════════════════════');
  console.log('  RESULT SUMMARY');
  console.log('  • ACCEPTED/SUBMITTED at initiation  → prompt WAS pushed to the phone.');
  console.log('  • FAILED/INSUFFICIENT_FUNDS         → user saw the prompt, entered PIN,');
  console.log('                                        operator declined for lack of funds.');
  console.log('  • REJECTED at initiation            → platform/payload bug; prompt never sent.');
  console.log('══════════════════════════════════════════════════');
  for (const r of results) {
    console.log(`  ${r.provider.padEnd(7)} init=${r.initStatus}  depositId=${r.depositId}`);
  }
}

main().catch((e) => {
  console.error('Fatal:', e);
  process.exit(1);
});
