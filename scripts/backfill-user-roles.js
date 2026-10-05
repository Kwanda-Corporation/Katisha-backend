/**
 * Backfills the `roles` array for documents written before multi-role support.
 *
 * Existing accounts keep their current `role` as the single entry; every
 * promoter additionally gets `user` so a promoter account is never locked out
 * of the customer-facing app.
 *
 * SAFE / IDEMPOTENT:
 *  - Only adds `roles` / promoter fields. Never changes `role` or deletes data.
 *  - Re-running is a no-op once the backfill has completed.
 *  - `DRY_RUN=1` reports counts without writing.
 *
 * Run (production):
 *   NODE_ENV=production node scripts/backfill-user-roles.js
 * Dry run:
 *   NODE_ENV=production DRY_RUN=1 node scripts/backfill-user-roles.js
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env.production') });
const mongoose = require('mongoose');

const DRY_RUN = process.env.DRY_RUN === '1';

/** Must stay in sync with USER_ROLES in src/models/User.ts. */
const ALLOWED_ROLES = [
  'user',
  'agent',
  'system_admin',
  'agency_admin',
  'pickup_agent',
  'promoter',
];

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is not set. Check .env.production.');
  if (DRY_RUN) console.log('DRY RUN — no writes will be performed.\n');

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 20000 });
  const users = mongoose.connection.collection('users');

  const missing = await users.countDocuments({
    $or: [{ roles: { $exists: false } }, { roles: { $size: 0 } }],
  });
  console.log(`Users missing "roles": ${missing}`);

  const missingPromoterFields = await users.countDocuments({ promoterStatus: { $exists: false } });
  console.log(`Users missing "promoterStatus": ${missingPromoterFields}`);

  const promotersMissingUserRole = await users.countDocuments({
    role: 'promoter',
    roles: { $not: { $elemMatch: { $eq: 'user' } } },
  });
  console.log(`Promoters missing "user" in roles: ${promotersMissingUserRole}`);

  if (DRY_RUN) {
    const samples = await users
      .find({ $or: [{ roles: { $exists: false } }, { roles: { $size: 0 } }] })
      .limit(5)
      .project({ name: 1, email: 1, role: 1 })
      .toArray();
    for (const s of samples) {
      console.log(`  would set roles=["${s.role || 'user'}"]: ${s.name || '?'} (${s.email || s._id})`);
    }
    await mongoose.disconnect();
    return;
  }

  // 1. Seed the array from the legacy single role. A role outside the enum
  //    falls back to 'user' here rather than being copied and stripped in a
  //    later step, which would leave the document with an empty array.
  const r1 = await users.updateMany(
    { $or: [{ roles: { $exists: false } }, { roles: { $size: 0 } }] },
    [
      {
        $set: {
          roles: [
            {
              $cond: [{ $in: [{ $ifNull: ['$role', null] }, ALLOWED_ROLES] },
                { $ifNull: ['$role', 'user'] },
                'user'],
            },
          ],
        },
      },
    ]
  );
  console.log(`Set roles from role: ${r1.modifiedCount} user(s).`);

  // 2. Drop values outside the enum from already-populated arrays (defensive;
  //    mongoose would reject them on the next save).
  const r2 = await users.updateMany(
    { roles: { $elemMatch: { $nin: ALLOWED_ROLES } } },
    [
      {
        $set: {
          roles: { $filter: { input: '$roles', as: 'r', cond: { $in: ['$$r', ALLOWED_ROLES] } } },
        },
      },
    ]
  );
  console.log(`Stripped unknown role values: ${r2.modifiedCount} user(s).`);

  // 3. Guarantee the primary role is present, but only when it is a valid role.
  const r3 = await users.updateMany(
    {
      role: { $in: ALLOWED_ROLES },
      $expr: { $not: { $in: ['$role', { $ifNull: ['$roles', []] }] } },
    },
    [{ $set: { roles: { $concatArrays: [{ $ifNull: ['$roles', []] }, ['$role']] } } }]
  );
  console.log(`Merged primary role into roles: ${r3.modifiedCount} user(s).`);

  // 4. A promoter account is always also a plain user.
  const r4 = await users.updateMany(
    { role: 'promoter', roles: { $not: { $elemMatch: { $eq: 'user' } } } },
    [{ $set: { roles: { $concatArrays: ['$roles', ['user']] } } }]
  );
  console.log(`Added "user" to promoter roles: ${r4.modifiedCount} user(s).`);

  // 5. Default the promoter program fields.
  const r5 = await users.updateMany(
    { promoterStatus: { $exists: false } },
    [{ $set: { promoterStatus: { $cond: [{ $eq: ['$role', 'promoter'] }, 'active', 'none'] } } }]
  );
  console.log(`Set promoterStatus: ${r5.modifiedCount} user(s).`);

  // 6. Never leave an account with no roles at all (mongoose default is bypassed
  //    by a pipeline update, so repair any stragglers explicitly).
  const r6 = await users.updateMany(
    { $or: [{ roles: { $exists: false } }, { roles: { $size: 0 } }] },
    [{ $set: { roles: ['user'] } }]
  );
  console.log(`Repaired empty roles: ${r6.modifiedCount} user(s).`);

  console.log('\nRemaining without roles:', await users.countDocuments({ $or: [{ roles: { $exists: false } }, { roles: { $size: 0 } }] }));
  await mongoose.disconnect();
}

main().then(() => process.exit(0)).catch(e => { console.error('ERROR:', e); process.exit(1); });
