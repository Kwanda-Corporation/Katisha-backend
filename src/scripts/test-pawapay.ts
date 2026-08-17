import axios from 'axios';
import { env } from '../config/env';
import { v4 as uuidv4 } from 'uuid';

const baseUrl = env.pawapay.sandboxBaseUrl;
const token = env.pawapay.sandboxToken;

// PawaPay sandbox test MSISDNs for MTN_MOMO_RWA (see docs/pawapay test numbers):
//   250783456789  -> deposit & payout COMPLETED
//   250783456129  -> SUBMITTED (pending)
//   250783456039  -> deposit PAYMENT_NOT_APPROVED
const successPhone = '250783456789';
const pendingPhone = '250783456129';

function depositPayload(depositId: string, phone: string, amount: string) {
  return {
    depositId,
    amount,
    currency: 'RWF',
    payer: { type: 'MMO', accountDetails: { phoneNumber: phone, provider: 'MTN_MOMO_RWA' } },
    customerMessage: 'Katisha Bus Ticket',
    metadata: [{ bookingId: 'TEST-12345678' }],
  };
}

function payoutPayload(payoutId: string, phone: string, amount: string) {
  return {
    payoutId,
    amount,
    currency: 'RWF',
    recipient: { type: 'MMO', accountDetails: { phoneNumber: phone, provider: 'MTN_MOMO_RWA' } },
    customerMessage: 'Katisha Bus Payout',
    metadata: [{ bookingId: 'TEST-12345678' }],
  };
}

async function main() {
  console.log('═══════════════════════════════════════════');
  console.log('  PAWAPAY SANDBOX END-TO-END TEST (v2 API)');
  console.log(`  Base URL : ${baseUrl}`);
  console.log('══════════════════════════════════════════');

  const http = axios.create({
    baseURL: baseUrl,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    timeout: 30000,
  });

  // ── 1. Token sanity: active configuration ──
  console.log('\n[1/6] GET /v2/active-conf (token + account config) ...');
  try {
    const res = await http.get('/v2/active-conf');
    const rwanda = res.data?.countries?.find((c: any) => c.country === 'RWA');
    console.log('  ✓ Company:', res.data?.companyName);
    console.log('  ✓ Rwanda providers:', rwanda?.providers?.map((p: any) => p.provider).join(', ') || 'none');
  } catch (e: any) {
    console.log('  ✖ Failed:', e.response?.status, JSON.stringify(e.response?.data) || e.message);
    if (e.response?.status === 401 || e.response?.status === 403) {
      console.log('  ✖ TOKEN REJECTED — aborting.');
      process.exit(1);
    }
  }

  // ── 2. Create deposit (success phone) ──
  const depositId = uuidv4();
  console.log(`\n[2/6] POST /v2/deposits depositId=${depositId} → ${successPhone} amount=2714`);
  try {
    const res = await http.post('/v2/deposits', depositPayload(depositId, successPhone, '2714'));
    console.log('  ✓ Response:', JSON.stringify(res.data));
  } catch (e: any) {
    console.log('  ✖ Deposit failed:', e.response?.status, JSON.stringify(e.response?.data) || e.message);
  }

  // ── 3. Verify deposit status (poll a few times) ──
  console.log(`\n[3/6] GET /v2/deposits/${depositId} ...`);
  for (let i = 0; i < 4; i++) {
    try {
      const res = await http.get(`/v2/deposits/${depositId}`);
      const st = res.data?.status;
      console.log(`  ✓ Attempt ${i + 1}: ${JSON.stringify(res.data)}`);
      if (st === 'COMPLETED' || st === 'FAILED') break;
    } catch (e: any) {
      console.log('  ✖ Verify failed:', e.response?.status, e.response?.data || e.message);
      break;
    }
    if (i < 3) await new Promise((r) => setTimeout(r, 2000));
  }

  // ── 4. Create payout ──
  const payoutId = uuidv4();
  console.log(`\n[4/6] POST /v2/payouts payoutId=${payoutId} → ${successPhone} amount=2000`);
  try {
    const res = await http.post('/v2/payouts', payoutPayload(payoutId, successPhone, '2000'));
    console.log('  ✓ Response:', JSON.stringify(res.data));
  } catch (e: any) {
    console.log('  ✖ Payout failed:', e.response?.status, JSON.stringify(e.response?.data) || e.message);
  }

  // ── 5. Verify payout status ──
  console.log(`\n[5/6] GET /v2/payouts/${payoutId} ...`);
  for (let i = 0; i < 4; i++) {
    try {
      const res = await http.get(`/v2/payouts/${payoutId}`);
      const st = res.data?.status;
      console.log(`  ✓ Attempt ${i + 1}: ${JSON.stringify(res.data)}`);
      if (st === 'COMPLETED' || st === 'FAILED' || st === 'CANCELLED') break;
    } catch (e: any) {
      console.log('  ✖ Verify failed:', e.response?.status, e.response?.data || e.message);
      break;
    }
    if (i < 3) await new Promise((r) => setTimeout(r, 2000));
  }

  // ── 6. Negative path: failed deposit phone ──
  const badDepositId = uuidv4();
  console.log(`\n[6/6] POST /v2/deposits (not-approved phone 250783456039) ...`);
  try {
    const res = await http.post('/v2/deposits', depositPayload(badDepositId, '250783456039', '2714'));
    console.log('  ✓ Initiation:', JSON.stringify(res.data));
  } catch (e: any) {
    console.log('  ✖ Failed:', e.response?.status, JSON.stringify(e.response?.data) || e.message);
  }

  console.log('\n══════════════════════════════════════════');
  console.log('  TEST COMPLETE');
  console.log('══════════════════════════════════════════');
}

main().catch((e) => {
  console.error('Fatal:', e);
  process.exit(1);
});
