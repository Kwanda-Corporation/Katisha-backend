import mongoose, { ClientSession } from 'mongoose';

/**
 * Runs `fn` inside a MongoDB multi-document transaction when the connected
 * deployment supports them (a replica set or sharded cluster), and otherwise
 * runs it sequentially with no session.
 *
 * Why the fallback: local development and the Jest suite use a standalone
 * `mongod`, which cannot start transactions and throws
 * "Transaction numbers are only allowed on a replica set member or mongos".
 * Seat integrity does not depend on the transaction — every write is guarded by
 * the unique `(trip, seatNumber)` index, so a lost race still surfaces as a
 * duplicate-key error. The transaction simply makes multi-seat writes atomic on
 * production (Atlas, a replica set).
 *
 * Detection is cached: the first call probes the server once and remembers the
 * answer for the process lifetime.
 */
let transactionsSupported: boolean | null = null;

async function detectTransactions(): Promise<boolean> {
  if (transactionsSupported !== null) return transactionsSupported;
  try {
    const db = mongoose.connection.db;
    if (!db) {
      transactionsSupported = false;
      return false;
    }
    const hello = await db.admin().command({ hello: 1 });
    // `setName` is present on replica set members; `msg: 'isdbgrid'` on mongos.
    transactionsSupported = Boolean(hello?.setName) || hello?.msg === 'isdbgrid';
  } catch {
    transactionsSupported = false;
  }
  return transactionsSupported;
}

export async function withTransaction<T>(
  fn: (session: ClientSession | null) => Promise<T>,
): Promise<T> {
  if (!(await detectTransactions())) {
    return fn(null);
  }

  const session = await mongoose.startSession();
  try {
    let result: T | undefined;
    await session.withTransaction(async () => {
      result = await fn(session);
    });
    return result as T;
  } finally {
    await session.endSession();
  }
}
