process.env.JWT_SECRET = 'test-secret';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
process.env.JWT_EXPIRY = '1h';
process.env.JWT_REFRESH_EXPIRY = '7d';
process.env.GOOGLE_CLIENT_ID = '';
process.env.NODE_ENV = 'test';
process.env.PAYMENT_ENV = 'sandbox';

import mongoose from 'mongoose';
import axios from 'axios';
import { PaymentService } from '../services/PaymentService';

// See api.test.ts: importing services loads `.env.development` (Atlas), so the
// test database URI must be set explicitly rather than inherited.
const MONGO_URI =
  process.env.TEST_MONGO_URI || 'mongodb://localhost:27017/vuduka_paytest';

jest.mock('axios', () => {
  const post = jest.fn();
  const get = jest.fn();
  return {
    create: jest.fn(() => ({ post, get })),
    post,
    get,
  };
});

const mockPost = (axios as unknown as { post: jest.Mock }).post;

beforeAll(async () => {
  await mongoose.connect(MONGO_URI);
}, 30000);

afterAll(async () => {
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
}, 10000);

describe('PaymentService.initiateCollection', () => {
  const params = {
    amount: 1500,
    currency: 'RWF',
    phoneNumber: '+250 793 216 191',
    method: 'mom' as const,
    bookingId: '507f1f77bcf86cd799439011',
  };

  it('marks the payment processing when pawaPay ACCEPTS the deposit', async () => {
    mockPost.mockResolvedValueOnce({ data: { status: 'ACCEPTED' } });
    const service = new PaymentService();
    const { payment } = await service.initiateCollection(params);
    expect(payment.status).toBe('processing');
  });

  it('marks the payment processing when pawaPay returns SUBMITTED', async () => {
    mockPost.mockResolvedValueOnce({ data: { status: 'SUBMITTED' } });
    const service = new PaymentService();
    const { payment } = await service.initiateCollection(params);
    expect(payment.status).toBe('processing');
  });

  it('throws the pawaPay failure reason when the deposit is REJECTED (e.g. amount out of bounds)', async () => {
    mockPost.mockResolvedValueOnce({
      data: {
        status: 'REJECTED',
        failureReason: {
          failureCode: 'AMOUNT_OUT_OF_BOUNDS',
          failureMessage:
            "The amount needs to be more than '5' and less than '2000000' for provider 'MTN_MOMO_RWA'",
        },
      },
    });
    const service = new PaymentService();
    await expect(service.initiateCollection(params)).rejects.toThrow(
      'Deposit rejected by pawaPay (AMOUNT_OUT_OF_BOUNDS)',
    );
  });
});
