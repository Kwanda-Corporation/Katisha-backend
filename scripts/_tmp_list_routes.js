require('dotenv').config({ path: require('path').join(process.cwd(), '.env.production') });
const mongoose = require('mongoose');

async function main() {
  const uri = process.env.MONGODB_URI;
  if (!uri || uri.startsWith('mongodb://localhost')) {
    throw new Error('Refusing: MONGODB_URI missing or local.');
  }
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 20000 });
  const db = mongoose.connection.db;

  const routes = await db.collection('routes').find({}).toArray();
  console.log('TOTAL ROUTES:', routes.length);

  const rows = routes.map((r) => ({
    origin: r.origin,
    destination: r.destination,
    via: r.via,
    countries: r.countries,
    status: r.status,
    price: r.price,
    agency: r.agency,
  }));
  console.log(JSON.stringify(rows, null, 2));

  const agencies = await db.collection('agencies').find({ status: 'active' }).project({ name: 1, _id: 1 }).toArray();
  console.log('\nACTIVE AGENCIES:', JSON.stringify(agencies.map((a) => ({ _id: a._id.toString(), name: a.name }))));

  await mongoose.disconnect();
}

main().catch((e) => { console.error(e.message); process.exit(1); });
