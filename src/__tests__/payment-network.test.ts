import { detectPaymentNetwork, paymentMethodForNetwork } from '../utils/paymentNetwork';

describe('detectPaymentNetwork', () => {
  it('detects Rwandan MTN numbers in every accepted spelling', () => {
    expect(detectPaymentNetwork('0788123456', 'RWA')).toBe('mtn');
    expect(detectPaymentNetwork('788123456', 'RWA')).toBe('mtn');
    expect(detectPaymentNetwork('+250 788 123 456', 'RWA')).toBe('mtn');
    expect(detectPaymentNetwork('250798123456', 'RWA')).toBe('mtn');
  });

  it('detects Rwandan Airtel numbers', () => {
    expect(detectPaymentNetwork('0728123456', 'RWA')).toBe('airtel');
    expect(detectPaymentNetwork('0738123456', 'RWA')).toBe('airtel');
    expect(detectPaymentNetwork('+250 728 123 456', 'RWA')).toBe('airtel');
  });

  it('detects other supported countries without prefix collisions', () => {
    expect(detectPaymentNetwork('0772123456', 'UGA')).toBe('mtn');
    expect(detectPaymentNetwork('0702123456', 'UGA')).toBe('airtel');
    expect(detectPaymentNetwork('0682123456', 'TZA')).toBe('airtel');
    expect(detectPaymentNetwork('0962123456', 'ZMB')).toBe('mtn');
  });

  it('returns null for empty, incomplete or unknown prefixes', () => {
    expect(detectPaymentNetwork('', 'RWA')).toBeNull();
    expect(detectPaymentNetwork('07', 'RWA')).toBeNull();
    expect(detectPaymentNetwork('0712345678', 'RWA')).toBeNull();
  });

  it('maps the detected network to the stored payment method', () => {
    expect(paymentMethodForNetwork('airtel')).toBe('airtel');
    expect(paymentMethodForNetwork('mtn')).toBe('mom');
    expect(paymentMethodForNetwork(null)).toBe('mom');
  });
});
