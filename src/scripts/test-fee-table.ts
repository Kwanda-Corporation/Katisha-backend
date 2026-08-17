import axios from 'axios';
import { env } from '../config/env';
import { v4 as uuidv4 } from 'uuid';

const http = axios.create({
  baseURL: env.pawapay.sandboxBaseUrl,
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.pawapay.sandboxToken}` },
  timeout: 30000,
});

const phone = '250783456789';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getBalance() {
  const res = await http.get('/v2/wallet-balances', { params: { country: 'RWA' } });
  const w = (res.data?.balances || []).find((b: any) => b.country === 'RWA') || res.data?.balances?.[0];
  return w ? Number(parseFloat(w.balance).toFixed(0)) : null;
}

async function createDeposit(amount: number) {
  const id = uuidv4();
  const res = await http.post('/v2/deposits', {
    depositId: id,
    amount: String(amount),
    currency: 'RWF',
    payer: { type: 'MMO', accountDetails: { phoneNumber: phone, provider: 'MTN_MOMO_RWA' } },
    customerMessage: 'Katisha Deposit Test',
    metadata: [{ test: 'batch-fee-test' }],
  });
  return { id, initiation: res.data };
}

async function pollDeposit(id: string) {
  for (let i = 0; i < 8; i++) {
    await sleep(2500);
    const res = await http.get(`/v2/deposits/${id}`);
    const st = res.data?.status;
    if (st === 'COMPLETED' || st === 'FAILED') return { attempts: i + 1, status: st, data: res.data };
  }
  return { attempts: 8, status: 'TIMEOUT' };
}

async function createPayout(amount: number) {
  const id = uuidv4();
  const res = await http.post('/v2/payouts', {
    payoutId: id,
    amount: String(amount),
    currency: 'RWF',
    recipient: { type: 'MMO', accountDetails: { phoneNumber: phone, provider: 'MTN_MOMO_RWA' } },
    customerMessage: 'Katisha Agency Settlement',
    metadata: [{ test: 'batch-fee-table' }],
  });
  return { id, initiation: res.data };
}

async function pollPayout(id: string) {
  for (let i = 0; i < 8; i++) {
    await sleep(2500);
    const res = await http.get(`/v2/payouts/${id}`);
    const st = res.data?.data?.status || res.data?.status;
    if (st === 'COMPLETED' || st === 'FAILED' || st === 'CANCELLED') return { attempts: i + 1, status: st, data: res.data };
  }
  return { attempts: 8, status: 'TIMEOUT' };
}

async function main() {
  console.log('════════════════════════════════════════════════════');
  console.log('  LIVE SANDBOX API TEST — FEE MEASUREMENT TABLE');
  console.log('  Base URL:', env.pawapay.sandboxBaseUrl);
  console.log('════════════════════════════════════════════════════');

  // 1. Starting balance
  const b0 = await getBalance();
  console.log('\n[0] GET /v2/wallet-balances (RWA) →', b0, 'RWF');

  // 2. Try to top up via a deposit
  const depAmount = 20000;
  const dep = await createDeposit(depAmount);
  console.log(`\n[1] POST /v2/deposits (${depAmount} RWF) →`, JSON.stringify(dep.initiation));
  const depPoll = await pollDeposit(dep.id);
  console.log(`    poll ${depPoll.attempts}x → deposit status:`, depPoll.status);
  const bAfterDep = await getBalance();
  console.log('    GET /v2/wallet-balances after deposit →', bAfterDep, 'RWF (credited?', (bAfterDep ?? 0) > (b0 ?? 0), ')');

  // 3. Payouts at increasing amounts
  const amounts = [100, 500, 1000];
  const rows: any[] = [];
  for (const amt of amounts) {
    const before = await getBalance();
    const { id, initiation } = await createPayout(amt);
    const poll = await pollPayout(id);
    await sleep(1000); // let ledger settle
    const after = await getBalance();
    const fee = before != null && after != null ? Math.max(0, before - after - amt) : null;
    rows.push({ amount: amt, balanceBefore: before, balanceAfter: after, fee, status: poll.status, attempts: poll.attempts, initiation: JSON.stringify(initiation) });
    console.log(`\n[${amounts.indexOf(amt) + 2}] POST /v2/payouts amount=${amt} → initiation ${JSON.stringify(initiation)}`);
    console.log(`    poll ${poll.attempts}x → ${poll.status}; balance ${before} → ${after}; fee = ${fee}`);
    await sleep(2000);
  }

  // 4. Table
  console.log('\n════════════════════════════════════════════════════');
  console.log('  RESULTS TABLE');
  console.log('════════════════════════════════════════════════════');
  console.log('┌────────┬───────────────┬──────────────┬─────────────┬────────────┐');
  console.log('│ Amount │ Balance Before │ Balance After│ Measured Fee│ Final State│');
  console.log('├────────┼───────────────┼──────────────┼─────────────┼────────────┤');
  for (const r of rows) {
    console.log(
      `│ ${String(r.amount).padEnd(6)} │ ${String(r.balanceBefore ?? '—').padEnd(13)} │ ${String(r.balanceAfter ?? '—').padEnd(12)} │ ${String(r.fee ?? '—').padEnd(11)} │ ${String(r.status).padEnd(10)} │`
    );
  }
  console.log('└────────┴───────────────┴──────────────┴─────────────┴────────────┘');
  process.exit(0);
}

main().catch((e) => {
  console.error('Fatal:', e.response?.data || e.message);
  process.exit(1);
});
