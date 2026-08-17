/**
 * Renames the production database from `vuduka` to `katisha` on MongoDB Atlas.
 * MongoDB has no native rename-DB, so this copies every collection (data +
 * indexes) from `vuduka` into `katisha`, preserving _ids so document
 * references stay valid.
 *
 * SAFETY: aborts if the target `katisha` database already contains documents.
 * Run:  NODE_ENV=production node scripts/migrate-vuduka-to-katisha.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env.production') });
const mongoose = require('mongoose');

const SOURCE_DB = 'vuduka';
const TARGET_DB = 'katisha';
const BATCH = 500;

async function main() {
  const uri = process.env.MONGODB_URI;
  const dbName = uri.split('?')[0].split('/').pop();
  if (dbName !== SOURCE_DB) {
    throw new Error(`Refusing to run: source URI points to "${dbName}", expected "${SOURCE_DB}".`);
  }
  if (dbName === TARGET_DB) {
    throw new Error(`Source and target are both "${TARGET_DB}". Nothing to do.`);
  }

  console.log(`Connecting to production (source DB "${SOURCE_DB}")...`);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 20000 });
  const client = mongoose.connection.client;
  const source = client.db(SOURCE_DB);
  const target = client.db(TARGET_DB);

  const collections = await source.listCollections().toArray();
  console.log(`Found ${collections.length} collections in "${SOURCE_DB}".`);

  for (const { name } of collections) {
    const srcColl = source.collection(name);
    const tgtColl = target.collection(name);

    const existing = await tgtColl.countDocuments();
    if (existing > 0) {
      throw new Error(`Target collection "${TARGET_DB}.${name}" already has ${existing} docs. Aborting to avoid clobbering.`);
    }

    // Copy indexes (skip the auto _id index).
    const indexes = await srcColl.indexes();
    for (const idx of indexes) {
      if (idx.name === '_id_') continue;
      const opts = {};
      if (idx.unique) opts.unique = true;
      if (idx.partialFilterExpression) opts.partialFilterExpression = idx.partialFilterExpression;
      if (idx.sparse) opts.sparse = true;
      if (idx.name) opts.name = idx.name;
      await tgtColl.createIndex(idx.key, opts);
    }

    // Copy documents in batches.
    const total = await srcColl.countDocuments();
    let copied = 0;
    const cursor = srcColl.find({}).batchSize(BATCH);
    while (await cursor.hasNext()) {
      const batch = [];
      while (batch.length < BATCH && await cursor.hasNext()) batch.push(await cursor.next());
      if (batch.length) {
        await tgtColl.insertMany(batch);
        copied += batch.length;
      }
    }
    console.log(`  ✓ ${name}: ${copied}/${total} docs, ${indexes.length} indexes → ${TARGET_DB}.${name}`);
  }

  // Verify.
  const targetCollections = await target.listCollections().toArray();
  console.log(`\nTarget "${TARGET_DB}" now has ${targetCollections.length} collections.`);
  for (const { name } of targetCollections) {
    const count = await target.collection(name).countDocuments();
    console.log(`  - ${name}: ${count} docs`);
  }

  await mongoose.disconnect();
}

main().then(() => process.exit(0)).catch(e => { console.error('ERROR:', e); process.exit(1); });
