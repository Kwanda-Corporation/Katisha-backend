import { env } from '../config/env';
import { paymentService } from '../services/PaymentService';

// ── What is being sent. Everything comes from the environment so this script
// can never transfer money by accident just because it exists in the repo. ──
// Required:
//   PAYOUT_AMOUNT         amount in CURRENCY (e.g. 42000)
//   PAYOUT_PHONE          recipient, E.164 (e.g. 2507XXXXXXXX)
//   PAYOUT_CONFIRM        must equal `PAYOUT_AMOUNT PAYOUT_PHONE` verbatim
// Optional:
//   PAYOUT_CURRENCY       defaults to RWF
//   PAYOUT_METHOD         defaults to mom
const AMOUNT = Number(process.env.PAYOUT_AMOUNT || 0);
const CURRENCY = process.env.PAYOUT_CURRENCY || 'RWF';
const PHONE = process.env.PAYOUT_PHONE || '';
const METHOD = (process.env.PAYOUT_METHOD || 'mom') as 'mom' | 'airtel' | 'mpesa';
const REFERENCE = `MANUAL-AGENCY-${Date.now()}`;

const EXPECTED_CONFIRM = `${process.env.PAYOUT_AMOUNT || ''} ${PHONE}`.trim();

async function main() {
  if (env.paymentEnv !== 'production') {
    console.error('paymentEnv is not "production" — aborting.');
    process.exit(1);
  }
  if (!Number.isFinite(AMOUNT) || AMOUNT <= 0 || !PHONE) {
    console.error('Set PAYOUT_AMOUNT and PAYOUT_PHONE before running this script.');
    process.exit(1);
  }
  if (process.env.PAYOUT_CONFIRM !== EXPECTED_CONFIRM) {
    console.error(`Set PAYOUT_CONFIRM to exactly: "${EXPECTED_CONFIRM}"`);
    process.exit(1);
  }

  console.log('══════════════════════════════════════════════');
  console.log('  PRODUCTION PAWAPAY PAYOUT');
  console.log('══════════════════════════════════════════════');
  console.log(`  base URL : ${env.pawapay.productionBaseUrl}`);
  console.log(`  paymentEnv: ${env.paymentEnv}`);
  console.log(`  amount   : ${AMOUNT} ${CURRENCY}`);
  console.log(`  recipient: ${PHONE}`);
  console.log('══════════════════════════════════════════════\n');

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