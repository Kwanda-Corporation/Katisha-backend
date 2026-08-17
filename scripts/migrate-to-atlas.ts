/**
 * One-shot migration: local MongoDB → Atlas.
 *
 * Usage:  npx tsx scripts/migrate-to-atlas.ts
 *
 * Reads LOCAL_URI and ATLAS_URI from env (falls back to .env.development values).
 * Exports every collection from local, then upserts into Atlas.
 */

import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '../.env.development') });

const LOCAL_URI  = process.env.LOCAL_URI  || 'mongodb://localhost:27017/vuduka_dev';
const ATLAS_URI  = process.env.ATLAS_URI  || process.env.MONGODB_URI || '';

if (!ATLAS_URI || ATLAS_URI.includes('localhost')) {
  console.error('ERROR: MONGODB_URI in .env.development must point to Atlas for this migration.');
  process.exit(1);
}

async function migrate() {
  console.log('──────────────────────────────────────────');
  console.log('  Katisha Database Migration: Local → Atlas');
  console.log('──────────────────────────────────────────\n');

  console.log(`Local:  ${LOCAL_URI}`);
  console.log(`Atlas:  ${ATLAS_URI.replace(/:[^:@]+@/, ':***@')}\n`);

  // Connect to both
  const localConn = await mongoose.createConnection(LOCAL_URI).asPromise();
  console.log('✓ Connected to local MongoDB');

  const atlasConn = await mongoose.createConnection(ATLAS_URI, {
    serverSelectionTimeoutMS: 15000,
  }).asPromise();
  console.log('✓ Connected to Atlas\n');

  try {
    const localDb = localConn.db!;
    const atlasDb = atlasConn.db!;

    const collections = await localDb.listCollections().toArray();
    console.log(`Found ${collections.length} collections to migrate:\n`);

    let totalDocs = 0;
    let totalErrors = 0;

    for (const colInfo of collections) {
      const colName = colInfo.name;
      const localCol = localDb.collection(colName);
      const atlasCol = atlasDb.collection(colName);

      const count = await localCol.countDocuments();
      if (count === 0) {
        console.log(`  ${colName}: 0 documents (skipped)`);
        continue;
      }

      process.stdout.write(`  ${colName}: ${count} documents ... `);

      // Fetch all documents from local
      const docs = await localCol.find({}).toArray();

      // Clear target collection in Atlas (optional: remove this line for upsert instead)
      await atlasCol.deleteMany({});

      // Bulk insert
      if (docs.length > 0) {
        // Strip _id if it would conflict, then insert
        const result = await atlasCol.insertMany(docs, { ordered: false }).catch(async (err) => {
          // If bulk insert fails (e.g. duplicate key), fall back to individual inserts
          let inserted = 0;
          let errors = 0;
          for (const doc of docs) {
            try {
              await atlasCol.replaceOne({ _id: doc._id }, doc, { upsert: true });
              inserted++;
            } catch {
              errors++;
            }
          }
          return { insertedCount: inserted, errors };
        });

        const inserted = 'insertedCount' in result ? result.insertedCount : (result as any).errors === undefined ? docs.length : 0;
        const errors = (result as any).errors ?? 0;
        totalDocs += inserted;
        totalErrors += errors;
        console.log(`✓ ${inserted} inserted${errors > 0 ? `, ${errors} errors` : ''}`);
      }
    }

    console.log(`\n──────────────────────────────────────────`);
    console.log(`  Migration complete!`);
    console.log(`  Total documents migrated: ${totalDocs}`);
    if (totalErrors > 0) {
      console.log(`  Errors: ${totalErrors}`);
    }
    console.log(`──────────────────────────────────────────\n`);

  } finally {
    await localConn.close();
    await atlasConn.close();
    console.log('Connections closed.');
  }
}

migrate().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
