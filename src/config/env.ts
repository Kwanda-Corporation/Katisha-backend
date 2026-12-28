import dotenv from 'dotenv';
import path from 'path';

const isProduction = process.env.NODE_ENV === 'production';
const envFile = isProduction ? '.env.production' : '.env.development';
dotenv.config({ path: path.resolve(__dirname, '../../', envFile) });
// `.env` holds this machine's local overrides. dotenv never overwrites a key
// that is already set, so without `override` the shared `.env.development`
// always won and local edits to `.env` silently did nothing. Production keeps
// `.env.production` authoritative and never lets `.env` override it.
if (!isProduction) {
  dotenv.config({ path: path.resolve(__dirname, '../../', '.env'), override: true });
}

if (process.env.NODE_ENV === 'production') {
  const problems: string[] = [];
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    problems.push('JWT_SECRET is missing or too short (minimum 32 characters)');
  }
  if (!process.env.JWT_REFRESH_SECRET || process.env.JWT_REFRESH_SECRET.length < 32) {
    problems.push('JWT_REFRESH_SECRET is missing or too short (minimum 32 characters)');
  }

  if (process.env.PAYMENT_ENV !== 'production') {
    problems.push('PAYMENT_ENV is not "production" — refusing to process payments in sandbox/development mode');
  }
  if (!process.env.PAWAPAY_PRODUCTION_TOKEN) {
    problems.push('PAWAPAY_PRODUCTION_TOKEN is missing');
  }
  if (!process.env.MONGODB_URI) {
    problems.push('MONGODB_URI is missing');
  } else if (!process.env.MONGODB_URI.includes('@')) {
    problems.push('MONGODB_URI must include credentials (user:pass@host) — unauthenticated Mongo is not allowed in production');
  }
  if (problems.length > 0) {
    throw new Error(`[env] Refusing to start in production: ${problems.join('; ')}`);
  }
}

function requireEnv(key: string, minLength = 1): string {
  const value = process.env[key];
  if (!value || value.length < minLength) {
    throw new Error(`[env] Missing or invalid required environment variable: ${key}`);
  }
  return value;
}

export const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '5001', 10),
  // Prefer compose/runtime MONGODB_URI (must include auth in production).
  mongodbUri:
    process.env.MONGODB_URI ||
    (process.env.NODE_ENV === 'production'
      ? (() => {
          throw new Error('MONGODB_URI is required in production');
        })()
      : 'mongodb://localhost:27017/katisha'),
  jwtSecret: process.env.JWT_SECRET || (process.env.NODE_ENV === 'production' ? (() => { throw new Error('JWT_SECRET is required in production'); })() : 'dev-secret-do-not-use-in-production'),
  jwtExpiry: process.env.JWT_EXPIRY || '24h',
  jwtRefreshSecret: process.env.JWT_REFRESH_SECRET || (process.env.NODE_ENV === 'production' ? (() => { throw new Error('JWT_REFRESH_SECRET is required in production'); })() : 'dev-refresh-secret-do-not-use-in-production'),
  jwtRefreshExpiry: process.env.JWT_REFRESH_EXPIRY || '30d',
  corsOrigin: 'https://katisha.today,http://katisha.today,https://api.katisha.today,http://102.202.208.146:5002,http://localhost:5173',
  paymentEnv: process.env.PAYMENT_ENV || 'sandbox',
  pawapay: {
    sandboxToken: process.env.PAWAPAY_SANDBOX_TOKEN || '',
    productionToken: process.env.PAWAPAY_PRODUCTION_TOKEN || '',
    sandboxBaseUrl: process.env.PAWAPAY_SANDBOX_BASE_URL || 'https://api.sandbox.pawapay.io',
    productionBaseUrl: process.env.PAWAPAY_PRODUCTION_BASE_URL || 'https://api.pawapay.io',
  },
  /** Mapbox server-side token: Directions (ETA/detour) + Geocoding (place search). */
  mapbox: {
    accessToken: process.env.MAPBOX_ACCESS_TOKEN || '',
  },
  uploadDir: process.env.UPLOAD_DIR || './uploads',
  maxFileSizeMB: parseInt(process.env.MAX_FILE_SIZE_MB || '10', 10),
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:5173',
  defaultLang: process.env.DEFAULT_LANG || 'en',
  supportedLangs: (process.env.SUPPORTED_LANGS || 'en,kin,fr,sw').split(','),
  cloudinary: {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME || '',
    apiKey: process.env.CLOUDINARY_API_KEY || '',
    apiSecret: process.env.CLOUDINARY_API_SECRET || '',
  },
  firebase: {
    // Path to the service-account JSON downloaded from Firebase console.
    serviceAccountPath:
      process.env.FIREBASE_SERVICE_ACCOUNT_PATH ||
      process.env.GOOGLE_APPLICATION_CREDENTIALS ||
      '',
    // Inline service-account JSON, or its base64 encoding. Handy for container
    // platforms that pass secrets as single-line environment variables.
    serviceAccountJson: process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '',
    projectId: process.env.FIREBASE_PROJECT_ID || 'katisha-c19f3',
  },
  smtp: {
    host: process.env.SMTP_HOST || '',
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.SMTP_FROM || 'noreply@katisha.today',
  },
  googleClientId: process.env.GOOGLE_CLIENT_ID || '',
  momoMerchantCode: process.env.MOMO_MERCHANT_CODE || '2228178',
  momoMerchantName: process.env.MOMO_MERCHANT_NAME || 'Manzi Alpe',
  momoUssdTemplate: process.env.MOMO_USSD_TEMPLATE || '*182*8*1*{{code}}*{{amount}}#',
  /**
   * PIN required to release money from the platform wallet. Payouts are manual
   * only, so this is the single control standing between a compromised admin
   * session and a real disbursement. Empty disables payouts entirely (fail
   * closed) rather than falling back to a guessable default.
   */
  payoutPin: process.env.PAYOUT_PIN || '',
  // Key used to encrypt the DB-stored payout PIN. Optional: when unset the PIN
  // is encrypted with the JWT secret so existing deployments need no new config.
  payoutPinEncKey: process.env.PAYOUT_PIN_ENC_KEY || '',
  pawapayDepositFeeRate: parseFloat(process.env.PAWAPAY_DEPOSIT_FEE_RATE || '0.018791'),
  pawapayPayoutFeeRate: parseFloat(process.env.PAWAPAY_PAYOUT_FEE_RATE || '0.01'),
  pawapayPayoutFixed: parseFloat(process.env.PAWAPAY_PAYOUT_FIXED || '60'),
};

if (!env.payoutPin) {
  // Not fatal — the API still serves everything else. A PIN set from the admin
  // dashboard (stored encrypted) takes over at boot; otherwise the env value is
  // the fallback and payouts stay disabled until one of the two is present.
  console.warn(
    '[env] PAYOUT_PIN is not set. Payouts use a PIN set from the admin dashboard, or stay DISABLED if none was set.',
  );
}
