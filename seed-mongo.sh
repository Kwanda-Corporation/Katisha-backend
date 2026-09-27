#!/usr/bin/env bash
# seed-mongo.sh — One-shot seeder: imports katisha-db-export.json into the
# self-hosted MongoDB container using MongoDB Extended JSON (EJSON) format.
#
# This script is called by the 'mongo-seed' Docker service in docker-compose.prod.yml.
# It is idempotent: if collections already have data it skips insertion to avoid duplicates.
#
# Environment:
#   MONGO_URI  — MongoDB connection URI (e.g. mongodb://mongodb:27017/katisha)

set -euo pipefail

SEED_FILE="/seed/katisha-db-export.json"
MONGO_URI="${MONGO_URI:-mongodb://mongodb:27017/katisha}"

echo "======================================="
echo ">>> MONGO SEED START"
echo ">>> URI: $MONGO_URI"
echo ">>> Seed file: $SEED_FILE"
echo "======================================="

if [ ! -f "$SEED_FILE" ]; then
  echo ">>> ERROR: Seed file not found at $SEED_FILE"
  exit 1
fi

# Use mongosh to import each collection from the JSON dump.
# The file is in MongoDB Extended JSON format (canonical, with $oid, $date etc.)
mongosh "$MONGO_URI" --quiet <<'EOF'
const fs = require('fs');

const raw = fs.readFileSync('/seed/katisha-db-export.json', 'utf8');
const dump = EJSON.parse(raw);
const collections = dump.collections;

let totalInserted = 0;

for (const [collName, docs] of Object.entries(collections)) {
  if (!Array.isArray(docs) || docs.length === 0) {
    print(`>>> SKIP  ${collName}: no documents`);
    continue;
  }

  const existing = db.getCollection(collName).countDocuments();
  if (existing > 0) {
    print(`>>> SKIP  ${collName}: already has ${existing} documents — skipping to avoid duplicates`);
    continue;
  }

  try {
    const result = db.getCollection(collName).insertMany(docs, { ordered: false });
    print(`>>> OK    ${collName}: inserted ${result.insertedCount} / ${docs.length} documents`);
    totalInserted += result.insertedCount;
  } catch (err) {
    print(`>>> WARN  ${collName}: insertMany error — ${err.message}`);
    // Partial write errors (duplicate _id etc.) are logged but don't abort
  }
}

print(`======================================`);
print(`>>> SEED COMPLETE — total inserted: ${totalInserted}`);
print(`======================================`);
EOF

echo ">>> Seed script finished"
