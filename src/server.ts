import express, { NextFunction, Request, Response } from 'express';
import { createServer } from 'http';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import path from 'path';
import mongoose from 'mongoose';
import { env } from './config/env';
import { connectDatabase } from './config/database';
import routes from './routes';
import { initSocket, closeSocket } from './services/SocketService';
import { initCloudinary } from './services/CloudinaryService';
import { initPush, isPushReady, getPushDisabledReason } from './services/PushService';
import { startPaymentOptionsRefresh } from './services/PaymentOptionsService';
import { startExchangeRateRefresh } from './services/ExchangeRateService';
import { startTicketCleanup, stopTicketCleanup } from './services/TicketCleanupService';
import { startPayoutReconciler, stopPayoutReconciler, loadPayoutPin } from './services/PayoutService';
import { startDepositVerifier, stopDepositVerifier } from './services/DepositVerifyService';
import { startAgentReminderService, stopAgentReminderService } from './services/AgentReminderService';
import { startPromoterPayoutScheduler, stopPromoterPayoutScheduler } from './services/PayoutCommissionService';
import { startTaxiSweeper, stopTaxiSweeper } from './services/TaxiSweeperService';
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
  exposedHeaders: ['Content-Disposition'],
}));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Input validation and sanitization
app.use(validateInput);

// Secure uploads directory - require auth or valid referer. Resolve from the
// same `UPLOAD_DIR` the upload middleware writes to, so the files can always
// be served back even when the deployment changes the directory.
app.use('/uploads', optionalAuthForUploads, express.static(path.resolve(env.uploadDir)));

// pawaPay webhook must NOT be rate-limited or behind authentication, and must
// stay reachable even if the /api limiter is saturated.
app.use(pawaPayRoutes);

app.use('/api/', apiLimiter);

app.use('/api', routes);

app.get('/health', (_req, res) => {
  // `push` makes a silently-disabled FCM setup visible from outside: a phone
  // with no registered token looks identical to a working one until you check
  // this. `pushDetail` names the missing config without exposing any secret.
  const pushReady = isPushReady();
  res.json({
    status: 'ok',
    push: pushReady ? 'ready' : 'disabled',
    ...(pushReady ? {} : { pushDetail: getPushDisabledReason() }),
    timestamp: new Date().toISOString(),
  });
});

/**
 * Last-resort error handler. Without it Express answers with an HTML
 * "Internal Server Error" page, which the Flutter client can only surface as a
 * wall of markup. Keeping the envelope JSON means the app can show the real
 * message (or a friendly fallback) for every failure.
 */
app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) return next(err);

  console.error('[API] Unhandled error:', err);
  const status =
    typeof err?.status === 'number' && err.status >= 400 && err.status < 600
      ? err.status
      : 500;
  return res.status(status).json({
    ok: false,
    message:
      status < 500
        ? err?.message || 'The request could not be completed.'
        : 'Something went wrong on the server. Please try again.',
  });
});

async function start() {
  await connectDatabase();

  // Hydrate the encrypted payout PIN so verification is ready before traffic.
  await loadPayoutPin();

  initCloudinary();
  initPush();
  initSocket(httpServer);

  // Warm the pawaPay country/provider cache now and keep it warm for the life
  // of the process, so the payment sheet never waits on the external API.
  startPaymentOptionsRefresh();
  // Keep the RWF→local-currency rates current so converted fares match reality.
  startExchangeRateRefresh();

  startTicketCleanup();
  startPayoutReconciler();
  startDepositVerifier();
  startAgentReminderService();
  startPromoterPayoutScheduler();
  // Expire unanswered taxi requests, release their seats and confirm refunds.
  startTaxiSweeper();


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
    stopPayoutReconciler();
    stopDepositVerifier();
    stopAgentReminderService();
    stopPromoterPayoutScheduler();
    stopTaxiSweeper();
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
