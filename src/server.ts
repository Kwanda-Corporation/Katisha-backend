import express from 'express';
import { createServer } from 'http';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import path from 'path';
import mongoose from 'mongoose';
import { env } from './config/env';
import { connectDatabase } from './config/database';
import routes from './routes';
import v1Routes from './routes/v1';
import { initSocket, closeSocket } from './services/SocketService';
import { ensureSystemLayouts } from './services/SeatService';
import { startSeatHoldCleanup, stopSeatHoldCleanup } from './services/SeatHoldCleanupService';
import { initCloudinary } from './services/CloudinaryService';
import { startTicketCleanup, stopTicketCleanup } from './services/TicketCleanupService';
import { startPayoutReconciler, stopPayoutReconciler, loadPayoutPin } from './services/PayoutService';
import { startDepositVerifier, stopDepositVerifier } from './services/DepositVerifyService';
import { startPromoterPayoutScheduler, stopPromoterPayoutScheduler } from './services/PayoutCommissionService';
import pawaPayRoutes from './routes/pawapay.routes';
import { apiLimiter } from './middlewares/rateLimiter';
import { validateInput } from './middlewares/validate';
import { optionalAuthForUploads } from './middlewares/uploadAuth';


const app = express();
app.set('trust proxy', 1); // Trust the first proxy (Nginx) for express-rate-limit
const httpServer = createServer(app);

app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
  hsts: {
    maxAge: 31536000,
    includeSubDomains: true,
    preload: true,
  },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'https:'],
      connectSrc: ["'self'"],
      fontSrc: ["'self'"],
      objectSrc: ["'none'"],
      mediaSrc: ["'self'"],
      frameSrc: ["'none'"],
    },
  },
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
}));
app.use(cors({
  origin: (origin, callback) => {
    const allowed = env.corsOrigin.split(',');
    if (!origin) return callback(null, true);
    for (const a of allowed) {
      if (origin === a) return callback(null, true);
      if (a.endsWith('/*') && origin.startsWith(a.slice(0, -1))) return callback(null, true);
    }
    if (/^https?:\/\/localhost(:\d+)?$/.test(origin)) return callback(null, true);
    callback(new Error('Not allowed by CORS'));
  },
  credentials: true,
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Input validation and sanitization
app.use(validateInput);

// Secure uploads directory - require auth or valid referer
app.use('/uploads', optionalAuthForUploads, express.static(path.resolve(__dirname, '../uploads')));

// pawaPay webhook must NOT be rate-limited or behind authentication, and must
// stay reachable even if the /api limiter is saturated.
app.use(pawaPayRoutes);

app.use('/api/', apiLimiter);

// Versioned API (seat selection + admin seat management). Mounted before the
// legacy router so `/api/v1/...` never falls through to it.
app.use('/api/v1', v1Routes);

app.use('/api', routes);

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

async function start() {
  await connectDatabase();

  // Hydrate the encrypted payout PIN so verification is ready before traffic.
  await loadPayoutPin();

  initCloudinary();
  initSocket(httpServer);

  // Ensure the global bus-layout presets exist and start releasing expired
  // checkout holds.
  await ensureSystemLayouts();
  startSeatHoldCleanup();

  startTicketCleanup();
  startPayoutReconciler();
  startDepositVerifier();
  startPromoterPayoutScheduler();


  httpServer.listen(env.port, () => {
    console.log(`[Server] Katisha API running on port ${env.port} [${env.nodeEnv}]`);
  });
}

start();

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[Server] Received ${signal}, shutting down gracefully...`);
  try {
    stopTicketCleanup();
    stopSeatHoldCleanup();
    stopPayoutReconciler();
    stopDepositVerifier();
    stopPromoterPayoutScheduler();
    closeSocket();
    httpServer.close();
    await mongoose.disconnect();
    console.log('[Server] Shutdown complete');
    process.exit(0);
  } catch (err) {
    console.error('[Server] Error during shutdown:', err);
    process.exit(1);
  }
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (reason) => {
  console.error('[Server] Unhandled rejection:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[Server] Uncaught exception:', err);
});

export default app;
