import mongoose from 'mongoose';
import { env } from './env';

/** Strips the credentials out of a connection string so it is safe to log. */
function redact(uri: string): string {
  return uri.replace(/\/\/[^@/]+@/, '//<credentials>@');
}

/**
 * Turns the driver's multi-hundred-line topology dump into the one or two
 * actions that actually fix it. Atlas failures are almost never code bugs:
 * they are network allow-list, paused free tier, or bad credentials.
 */
function explain(error: unknown): string[] {
  const err = error as { name?: string; message?: string; reason?: { type?: string } };
  const hints: string[] = [];

  if (err?.name === 'MongooseServerSelectionError' || err?.reason?.type === 'ReplicaSetNoPrimary') {
    hints.push('The driver reached no primary. For an Atlas URI this is almost always one of:');
    hints.push('  1. Your IP is not in the cluster IP Access List (add 0.0.0.0/0 for dev only).');
    hints.push('  2. An M0 free-tier cluster was paused by inactivity — resume it in Atlas.');
    hints.push('  3. The database user/password in the URI is wrong, or was deleted.');
    hints.push('  4. The password contains characters that must be percent-encoded (@ : / ? # [ ] %).');
  } else if (err?.name === 'MongoServerError' && /auth/i.test(err.message ?? '')) {
    hints.push('MongoDB rejected the credentials. Check the username and password in MONGODB_URI.');
  }

  hints.push(`Target: ${redact(env.mongodbUri)}`);
  hints.push('To run against a local mongod instead, set MONGODB_URI in .env to mongodb://localhost:27017/vuduka');
  hints.push('(.env overrides .env.development in development; in production .env.production wins.)');

  return hints;
}

export async function connectDatabase(): Promise<void> {
  try {
    await mongoose.connect(env.mongodbUri);
    console.log('[DB] Connected to MongoDB:', redact(env.mongodbUri));
  } catch (error) {
    console.error('[DB] Connection failed:', (error as Error)?.name ?? error);
    for (const line of explain(error)) console.error('[DB]', line);
    process.exit(1);
  }

  mongoose.connection.on('error', (err) => {
    console.error('[DB] Runtime error:', err);
  });
}
