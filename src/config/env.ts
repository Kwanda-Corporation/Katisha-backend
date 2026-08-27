import dotenv from 'dotenv';
import path from 'path';

const envFile = process.env.NODE_ENV === 'production' ? '.env.production' : '.env.development';
dotenv.config({ path: path.resolve(__dirname, '../../', envFile) });
dotenv.config({ path: path.resolve(__dirname, '../../', '.env') });

const FALLBACK_SECRET = 'fallback-secret';
const FALLBACK_REFRESH_SECRET = 'fallback-refresh-secret';
const FALLBACK_MONGODB_URI = 'mongodb://localhost:27017/vuduka';

if (process.env.NODE_ENV === 'production') {
  const problems: string[] = [];
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET === FALLBACK_SECRET) {
    problems.push('JWT_SECRET is missing or still the fallback value');
  }
  if (!process.env.JWT_REFRESH_SECRET || process.env.JWT_REFRESH_SECRET === FALLBACK_REFRESH_SECRET) {
    problems.push('JWT_REFRESH_SECRET is missing or still the fallback value');
  }
  if (!process.env.MONGODB_URI || process.env.MONGODB_URI === FALLBACK_MONGODB_URI) {
    problems.push('MONGODB_URI is missing or still the local fallback');
  }
  if (process.env.PAYMENT_ENV !== 'production') {
    problems.push('PAYMENT_ENV is not "production" — refusing to process payments in sandbox/development mode');
  }
  if (!process.env.PAWAPAY_PRODUCTION_TOKEN) {
    problems.push('PAWAPAY_PRODUCTION_TOKEN is missing');
  }
  if (problems.length > 0) {
    throw new Error(`[env] Refusing to start in production: ${problems.join('; ')}`);
  }
}

export const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '5001', 10),
  mongodbUri: process.env.MONGODB_URI || 'mongodb://localhost:27017/vuduka',
  jwtSecret: process.env.JWT_SECRET || 'fallback-secret',
  jwtExpiry: process.env.JWT_EXPIRY || '24h',
  jwtRefreshSecret: process.env.JWT_REFRESH_SECRET || 'fallback-refresh-secret',
  jwtRefreshExpiry: process.env.JWT_REFRESH_EXPIRY || '30d',
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5173',
  paymentEnv: process.env.PAYMENT_ENV || 'sandbox',
  pawapay: {
    sandboxToken: process.env.PAWAPAY_SANDBOX_TOKEN || '',
    productionToken: process.env.PAWAPAY_PRODUCTION_TOKEN || '',
    sandboxBaseUrl: process.env.PAWAPAY_SANDBOX_BASE_URL || 'https://api.sandbox.pawapay.io',
    productionBaseUrl: process.env.PAWAPAY_PRODUCTION_BASE_URL || 'https://api.pawapay.io',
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
  smtp: {
    host: process.env.SMTP_HOST || '',
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.SMTP_FROM || 'noreply@katisha.today',
  },
  googleClientId: process.env.GOOGLE_CLIENT_ID || '38675978825-8bhtep3f7f9hi60hkaln4s3ab9hggd8a.apps.googleusercontent.com',
  momoMerchantCode: process.env.MOMO_MERCHANT_CODE || '2228178',
  momoMerchantName: process.env.MOMO_MERCHANT_NAME || 'Manzi Alpe',
  momoUssdTemplate: process.env.MOMO_USSD_TEMPLATE || '*182*8*1*{{code}}*{{amount}}#',
  pawapayDepositFeeRate: parseFloat(process.env.PAWAPAY_DEPOSIT_FEE_RATE || '0.018791'),
  pawapayPayoutFeeRate: parseFloat(process.env.PAWAPAY_PAYOUT_FEE_RATE || '0.01'),
  pawapayPayoutFixed: parseFloat(process.env.PAWAPAY_PAYOUT_FIXED || '60'),
};
