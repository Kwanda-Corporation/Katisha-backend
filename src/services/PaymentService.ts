import axios from 'axios';
import { env } from '../config/env';
import { v4 as uuidv4 } from 'uuid';
import Payment from '../models/Payment';

const PROVIDER_MAP: Record<string, string> = {
  mom: 'MTN_MOMO_RWA',
  airtel: 'AIRTEL_RWA',
  mpesa: 'MPESA_RWA',
};

const toMsisdn = (phone: string): string => phone.replace(/[^0-9]/g, '');

/** Extract the real pawaPay reason (failureReason / errorMessage) instead of masking it. */
/**
 * Normalise a provider failure into a single readable message.
 *
 * pawaPay reports the machine-readable reason in `failureReason.failureCode` and
 * the human text in `failureReason.failureMessage`. The code is kept as a
 * `CODE: message` prefix because callers decide permanent-vs-transient purely
 * by matching codes against the message — dropping the code here would make
 * every provider rejection look retryable and strand promoter balances.
 */
function errorMessage(error: any, fallback: string): string {
  const data = error?.response?.data;
  const reason = data?.failureReason;
  const code = reason?.failureCode;
  const candidate =
    reason?.failureMessage || data?.errorMessage || data?.message || error?.message;
  if (candidate && !/^Request failed with status code/.test(candidate)) {
    return code && !String(candidate).includes(code) ? `${code}: ${candidate}` : String(candidate);
  }
  return fallback;
}

export class PaymentService {
  private get baseUrl(): string {
    return env.paymentEnv === 'production'
      ? env.pawapay.productionBaseUrl
      : env.pawapay.sandboxBaseUrl;
  }

  private get token(): string {
    return env.paymentEnv === 'production'
      ? env.pawapay.productionToken
      : env.pawapay.sandboxToken;
  }

  private get http() {
    return axios.create({
      baseURL: this.baseUrl,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.token}`,
      },
      timeout: 10000,
    });
  }

  async initiateCollection(params: {
    amount: number;
    currency: string;
    phoneNumber: string;
    method: string;
    /** pawaPay provider code selected by the traveller (country-aware). */
    provider?: string;
    /** ISO3 country of the selected provider. */
    country?: string;
    /** RWF value of one unit of `currency`, for reporting. */
    fxRate?: number;
    /** Bus booking being paid (absent for taxi collections). */
    bookingId?: string;
    /** Taxi booking being paid (absent for bus collections). */
    taxiBookingId?: string;
  }): Promise<{ payment: any; depositId: string }> {
    const depositId = uuidv4();
    const provider = params.provider || PROVIDER_MAP[params.method] || PROVIDER_MAP.mom;
    if (!params.bookingId && !params.taxiBookingId) {
      throw new Error('A booking id is required to initiate a collection');
    }

    const payment = await Payment.create({
      booking: params.bookingId,
      taxiBooking: params.taxiBookingId,
      purpose: params.taxiBookingId ? 'taxi' : 'bus',
      kind: 'collection',
      amount: params.amount,
      currency: params.currency,
      country: params.country,
      fxRate: params.fxRate,
      method: params.method,
      phone: params.phoneNumber,
      status: 'pending',
      provider,
      depositId,
      clientReference: `BOK-${String(params.bookingId ?? params.taxiBookingId).slice(-8)}`,
    });

    if (env.paymentEnv === 'development') {
      payment.status = 'paid';
      payment.transactionId = `SIM-${Date.now()}`;
      await payment.save();

      return { payment, depositId };
    }

    try {
      const response = await this.http.post('/v2/deposits', {
        depositId,
        amount: params.amount.toFixed(0),
        currency: params.currency,
        payer: {
          type: 'MMO',
          accountDetails: {
            phoneNumber: toMsisdn(params.phoneNumber),
            provider,
          },
        },
        customerMessage: 'Katisha Bus Ticket',
        metadata: [{ bookingId: params.bookingId }],
      });

      const depositStatus = response.data?.status;
      if (!['ACCEPTED', 'SUBMITTED'].includes(depositStatus)) {
        const reason = response.data?.failureReason;
        throw new Error(
          `Deposit rejected by pawaPay (${reason?.failureCode || depositStatus || 'UNKNOWN'}): ` +
            `${reason?.failureMessage || 'No failure message'}`,
        );
      }

      payment.status = 'processing';
      await payment.save();

      return { payment, depositId };
    } catch (error: any) {
      payment.status = 'failed';
      await payment.save();
      throw new Error(errorMessage(error, 'Payment initiation failed'));
    }
  }

  async verifyCollection(depositId: string): Promise<{ status: string }> {
    if (env.paymentEnv === 'development') {
      return { status: 'COMPLETED' };
    }

    try {
      const response = await this.http.get(`/v2/deposits/${depositId}`);
      // pawaPay wraps the deposit in `data` and uses the top-level `status` as a
      // search-result flag (FOUND/NOT_FOUND). The real deposit state lives at
      // `data.data.status` — mirror verifyPayout so 'COMPLETED' is actually seen.
      const inner = response.data?.data?.status;
      return { status: inner || response.data?.status || 'NOT_FOUND' };
    } catch (err: any) {
      // Transport/HTTP error (timeout, 5xx, network) — log for debugging and
      // report UNKNOWN so the caller knows the check failed (rather than
      // silently treating it as "still processing").
      const reason = err?.code || err?.message || 'unknown';
      console.warn(`[Payment] verifyCollection failed for ${depositId}: ${reason}`);
      return { status: 'UNKNOWN' };
    }
  }

  /**
   * One aggregated payout for all pending agency funds (nightly batch).
   * A single payout = a single pawaPay transaction fee instead of one per booking.
   */
  async initiateBatchPayout(params: {
    amount: number;
    currency: string;
    phoneNumber: string;
    method: 'mom' | 'airtel' | 'mpesa';
    batchId: string;
    bookingCount: number;
  }): Promise<{ payoutId: string }> {
    const payoutId = uuidv4();
    const provider = PROVIDER_MAP[params.method];

    if (env.paymentEnv === 'development') {
      return { payoutId: `SIM-PO-${Date.now()}` };
    }

    try {
      const response = await this.http.post('/v2/payouts', {
        payoutId,
        amount: params.amount.toFixed(0),
        currency: params.currency,
        recipient: {
          type: 'MMO',
          accountDetails: {
            phoneNumber: toMsisdn(params.phoneNumber),
            provider,
          },
        },
        customerMessage: 'Katisha Settlement',
        metadata: [
          { batchId: params.batchId },
          { bookingCount: String(params.bookingCount) },
        ],
      });

      if (response.data?.status && response.data.status !== 'ACCEPTED') {
        const reason = response.data?.failureReason;
        throw new Error(
          `Payout rejected by pawaPay (${reason?.failureCode || response.data.status}): ` +
            `${reason?.failureMessage || 'No failure message'}`,
        );
      }

      return { payoutId };
    } catch (error: any) {
      throw new Error(errorMessage(error, 'Batch payout initiation failed'));
    }
  }

  /**
   * Sends a refund back to the passenger's mobile-money number as a pawaPay
   * payout (same rail as agency settlements — a separate, directly supported
   * payout from the platform wallet). The payout id is generated here and
   * stored on the Refund so the sweeper can verify it later.
   *
   * `completed` is true when the provider confirms synchronously (or in the
   * local development simulation); otherwise the payout is in flight and must
   * be confirmed with `verifyPayout(refund.providerRefundId)`.
   */
  async initiateRefundPayout(params: {
    refundId: string;
    amount: number;
    currency?: string;
    phoneNumber: string;
    method?: string;
    provider?: string;
  }): Promise<{ payoutId: string; completed: boolean }> {
    const payoutId = uuidv4();
    if (env.paymentEnv === 'development') {
      return { payoutId: `SIM-RF-${Date.now()}`, completed: true };
    }
    const provider =
      params.provider || PROVIDER_MAP[params.method || 'mom'] || PROVIDER_MAP.mom;
    try {
      const response = await this.http.post('/v2/payouts', {
        payoutId,
        amount: Number(params.amount).toFixed(0),
        currency: params.currency || 'RWF',
        recipient: {
          type: 'MMO',
          accountDetails: {
            phoneNumber: toMsisdn(params.phoneNumber),
            provider,
          },
        },
        customerMessage: 'Katisha Refund',
        metadata: [{ refundId: params.refundId }],
      });
      const status = response.data?.status;
      if (status && status !== 'ACCEPTED' && status !== 'COMPLETED') {
        const reason = response.data?.failureReason;
        throw new Error(
          `Refund payout rejected by pawaPay (${reason?.failureCode || status}): ` +
            `${reason?.failureMessage || 'No failure message'}`,
        );
      }
      return { payoutId, completed: status === 'COMPLETED' };
    } catch (error: any) {
      throw new Error(errorMessage(error, 'Refund payout initiation failed'));
    }
  }

  /** Current wallet balance for a country (e.g. RWA → RWF). Returns null when unknown/unavailable. */
  async getWalletBalance(country = 'RWA'): Promise<number | null> {
    if (env.paymentEnv === 'development') return null;

    try {
      const response = await this.http.get('/v2/wallet-balances', { params: { country } });
      const balances: Array<{ balance?: string; currency?: string; country?: string }> =
        response.data?.balances || [];
      const wallet = balances.find(
        (b) => b.country?.toUpperCase() === country.toUpperCase()
      ) || balances[0];
      if (!wallet || wallet.balance === undefined) return null;
      return Number(parseFloat(wallet.balance).toFixed(0));
    } catch (error: any) {
      console.warn('[Payment] Could not fetch wallet balance:', errorMessage(error, 'unknown'));
      return null;
    }
  }

  /** Poll a payout by id — used to reconcile nightly batches.
   *  Response shape: { status: 'FOUND', data: { status: 'COMPLETED'|... } }.
   *  The actual payout state lives in data.status; top-level status is a search result flag. */
  async verifyPayout(payoutId: string): Promise<{ status: string }> {
    if (env.paymentEnv === 'development') return { status: 'COMPLETED' };

    try {
      const response = await this.http.get(`/v2/payouts/${payoutId}`);
      const inner = response.data?.data?.status;
      return { status: inner || response.data?.status || 'NOT_FOUND' };
    } catch {
      return { status: 'FAILED' };
    }
  }
}

export const paymentService = new PaymentService();
