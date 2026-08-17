import { paymentService } from '../services/PaymentService';

// Sandbox test MSISDN that completes payouts (see docs/pawapay):
//   250783456789 -> payout COMPLETED
//   250783456129 -> payout SUBMITTED (pending)
const phone = process.env.PAYOUT_TEST_PHONE || '250783456789';

async function main() {
  console.log('═══════════════════════════════════════════');
  console.log('  BATCH PAYOUT + WALLET BALANCE TEST');
  console.log('══════════════════════════════════════════');

  // ── 1. Wallet balance ──
  console.log('\n[1/3] getWalletBalance(RWA) ...');
  const balance = await paymentService.getWalletBalance('RWA');
  console.log('  ✓ Balance:', balance === null ? 'unavailable (null)' : `${balance} RWF`);

  // ── 2. Batch payout (single aggregated transaction) ──
  console.log(`\n[2/3] initiateBatchPayout → ${phone} amount=100`);
  try {
    const { payoutId } = await paymentService.initiateBatchPayout({
      amount: 100,
      currency: 'RWF',
      phoneNumber: phone,
      method: 'mom',
      batchId: `TEST-BATCH-${Date.now()}`,
      bookingCount: 3,
    });
    console.log('  ✓ payoutId:', payoutId);

    // ── 3. Verify payout status ──
    console.log(`\n[3/3] verifyPayout(${payoutId}) ...`);
    for (let i = 0; i < 4; i++) {
      const { status } = await paymentService.verifyPayout(payoutId);
      console.log(`  ✓ Attempt ${i + 1}: ${status}`);
      if (status === 'COMPLETED' || status === 'FAILED' || status === 'CANCELLED') break;
      if (i < 3) await new Promise((r) => setTimeout(r, 2000));
    }

    // Re-check balance to observe the effect
    const after = await paymentService.getWalletBalance('RWA');
    console.log('\n[post] Balance after payout:', after === null ? 'unavailable' : `${after} RWF`);

    console.log('\n══════════════════════════════════════════');
    console.log('  TEST COMPLETE');
    console.log('══════════════════════════════════════════');
  } catch (e: any) {
    console.log('  ✖ Batch payout failed:', e.message);
    console.log('══════════════════════════════════════════');
    console.log('  TEST FAILED');
    process.exit(1);
  }
}

main().catch((e) => {
  console.error('Fatal:', e);
  process.exit(1);
});
