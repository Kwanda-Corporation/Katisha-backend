import { env } from '../config/env';
import { paymentService } from '../services/PaymentService';

// ── What is being sent. Do not change without confirming with the payer. ──
const AMOUNT = 42000;
const CURRENCY = 'RWF';
const PHONE = '250793216191'; // E.164, MTN MoMo
const METHOD = 'mom' as const;
const REFERENCE = `MANUAL-AGENCY-${Date.now()}`;

async function main() {
  console.log('══════════════════════════════════════════════');
  console.log('  PRODUCTION PAWAPAY PAYOUT');
  console.log('══════════════════════════════════════════════');
  console.log(`  base URL : ${env.pawapay.productionBaseUrl}`);
  console.log(`  paymentEnv: ${env.paymentEnv}`);
  console.log(`  amount   : ${AMOUNT} ${CURRENCY}`);
  console.log(`  recipient: ${PHONE}`);
  console.log('══════════════════════════════════════════════\n');

  if (env.paymentEnv !== 'production') {
    console.error('✖ paymentEnv is not "production" — aborting.');
    process.exit(1);
  }
  if (!/^250\d{9}$/.test(PHONE)) {
    console.error(`✖ ${PHONE} is not a valid Rwandan E.164 MSISDN (expected 250XXXXXXXXX).`);
    process.exit(1);
  }

  const before = await paymentService.getWalletBalance('RWA');
  console.log(`wallet balance before : ${before === null ? 'unavailable' : `${before} ${CURRENCY}`}`);
  if (before !== null && before < AMOUNT) {
    console.error(`✖ Insufficient balance: need ${AMOUNT}, have ${before}. Nothing sent.`);
    process.exit(1);
  }

  console.log(`\nsending ${AMOUNT} ${CURRENCY} → ${PHONE} ...`);
  const { payoutId } = await paymentService.initiateBatchPayout({
    amount: AMOUNT,
    currency: CURRENCY,
    phoneNumber: PHONE,
    method: METHOD,
    batchId: REFERENCE,
    bookingCount: 0,
  });
  console.log(`\n✓ accepted by pawaPay`);
  console.log(`  payoutId : ${payoutId}`);
  console.log(`  reference: ${REFERENCE}`);

  console.log('\npolling settlement status ...');
  for (let i = 1; i <= 6; i++) {
    const { status } = await paymentService.verifyPayout(payoutId);
    console.log(`  attempt ${i}: ${status}`);
    if (status === 'COMPLETED' || status === 'FAILED' || status === 'CANCELLED') break;
    if (i < 6) await new Promise((r) => setTimeout(r, 5000));
  }

  const after = await paymentService.getWalletBalance('RWA');
  console.log(`\nwallet balance after  : ${after === null ? 'unavailable' : `${after} ${CURRENCY}`}`);
  if (before !== null && after !== null) {
    console.log(`debited from wallet    : ${before - after} ${CURRENCY}`);
  }
  console.log('\nNOTE: this transfer is recorded only at pawaPay. No PayoutBatch or');
  console.log('Booking disbursement record was created — reconcile it against the');
  console.log('booking in the pawaPay dashboard.');
}

main().catch((e) => {
  console.error('\n✖ Fatal:', e?.message || e);
  process.exit(1);
});