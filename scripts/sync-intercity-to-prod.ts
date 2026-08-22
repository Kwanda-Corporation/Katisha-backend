import mongoose from 'mongoose';
import fs from 'fs';
import path from 'path';
import { env } from '../src/config/env';

const prodUri = fs
  .readFileSync(path.resolve(__dirname, '../.env.production'), 'utf8')
  .split(/\r?\n/)
  .find(l => l.startsWith('MONGODB_URI='))
  ?.slice('MONGODB_URI='.length)
  .trim();

if (!prodUri) throw new Error('MONGODB_URI not found in .env.production');

interface AgencyDoc {
  _id: any;
  name: string;
  email?: string;
  phone?: string;
  address?: string;
  logo?: string | null;
  provinces?: string[];
  workingHours?: unknown[];
  accountNumber?: string;
  accountType?: string;
  accountName?: string;
  status?: string;
  featured?: boolean;
  createdBy?: any;
}

interface RouteDoc {
  _id: any;
  agency: any;
  type: string;
  origin: string;
  destination: string;
  via?: string | null;
  price: number;
  provinces?: string[];
  countries?: string[];
  status?: string;
  estimatedDuration?: string;
  departureTimes?: string[];
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function main() {
  const dev = await mongoose.createConnection(env.mongodbUri).asPromise();
  const prod = await mongoose.createConnection(prodUri).asPromise();

  const devRoutes = await dev.collection('routes').find({ type: 'intercity' }).toArray() as unknown as RouteDoc[];
  console.log(`[sync] dev intercity routes: ${devRoutes.length}`);

  const prodAdmin = await prod.collection('users').findOne(
    { role: { $in: ['system_admin', 'super_admin'] } },
    { sort: { createdAt: 1 } },
  );

  let agenciesCreated = 0;
  let agenciesUpdated = 0;
  let routesCreated = 0;
  let routesUpdated = 0;

  for (const route of devRoutes) {
    const devAgency = await dev.collection('agencies').findOne({ _id: route.agency }) as unknown as AgencyDoc | null;
    if (!devAgency) {
      console.warn(`[sync] skip ${route.origin}->${route.destination}: dev agency not found`);
      continue;
    }

    const agencyFields = {
      name: devAgency.name,
      email: devAgency.email ?? '',
      phone: devAgency.phone ?? '',
      address: devAgency.address ?? '',
      provinces: devAgency.provinces ?? [],
      workingHours: devAgency.workingHours ?? [],
      accountNumber: devAgency.accountNumber ?? '',
      accountType: ['mom', 'airtel', 'mpesa'].includes(devAgency.accountType || '') ? devAgency.accountType : 'mom',
      accountName: devAgency.accountName || devAgency.name,
    };

    let prodAgency = await prod.collection('agencies').findOne({
      name: { $regex: `^${escapeRegex(devAgency.name)}$`, $options: 'i' },
    }) as unknown as AgencyDoc | null;

    if (!prodAgency) {
      const res = await prod.collection('agencies').insertOne({
        ...agencyFields,
        logo: devAgency.logo ?? null,
        status: 'active',
        featured: false,
        createdBy: prodAdmin?._id ?? devAgency.createdBy,
        busLayout: { enabled: false, rows: 10, leftPerRow: 2, rightPerRow: 2 },
        blockedDates: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      prodAgency = { _id: res.insertedId } as AgencyDoc;
      agenciesCreated++;
      console.log(`[sync] agency created: ${devAgency.name}`);
    } else {
      await prod.collection('agencies').updateOne(
        { _id: prodAgency._id },
        {
          $set: {
            ...agencyFields,
            ...(devAgency.logo ? { logo: devAgency.logo } : {}),
            updatedAt: new Date(),
          },
        },
      );
      agenciesUpdated++;
    }

    const filter = {
      agency: prodAgency._id,
      type: 'intercity',
      origin: route.origin,
      destination: route.destination,
      via: route.via || null,
    };

    const res = await prod.collection('routes').updateOne(filter, {
      $set: {
        price: route.price,
        provinces: route.provinces ?? [],
        countries: route.countries ?? [],
        status: route.status || 'active',
        estimatedDuration: route.estimatedDuration,
        departureTimes: route.departureTimes ?? [],
        updatedAt: new Date(),
      },
      $setOnInsert: {
        agency: prodAgency._id,
        type: 'intercity',
        origin: route.origin,
        destination: route.destination,
        via: route.via || null,
        createdAt: new Date(),
      },
    }, { upsert: true });

    if (res.upsertedCount) {
      routesCreated++;
      console.log(`[sync] route created: ${route.origin} -> ${route.destination}${route.via ? ` via ${route.via}` : ''} @ ${route.price}`);
    } else if (res.matchedCount) {
      routesUpdated++;
    }
  }

  console.log(`[sync] done. agencies: created=${agenciesCreated} updated=${agenciesUpdated} | routes: created=${routesCreated} updated=${routesUpdated}`);

  const [ea, ic] = await Promise.all([
    prod.collection('routes').countDocuments({ type: 'east_africa' }),
    prod.collection('routes').countDocuments({ type: 'intercity' }),
  ]);
  console.log(`[verify] prod routes: east_africa=${ea} intercity=${ic}`);

  console.log('[verify] per-agency intercity route counts (dev -> prod):');
  const devAgencies = await dev.collection('agencies').find({}).toArray() as unknown as AgencyDoc[];
  const devRouteCounts = new Map<string, number>();
  for (const r of devRoutes) {
    devRouteCounts.set(String(r.agency), (devRouteCounts.get(String(r.agency)) || 0) + 1);
  }

  let mismatches = 0;
  let orphans = 0;

  for (const [devAgencyIdStr, count] of devRouteCounts) {
    const devAgency = devAgencies.find(a => String(a._id) === devAgencyIdStr);
    if (!devAgency) continue;
    const prodAgency = await prod.collection('agencies').findOne({
      name: { $regex: `^${escapeRegex(devAgency.name)}$`, $options: 'i' },
    });
    if (!prodAgency) {
      console.log(`  MISSING AGENCY in prod: ${devAgency.name} (${count} routes)`);
      mismatches++;
      continue;
    }
    const prodCount = await prod.collection('routes').countDocuments({ agency: prodAgency._id, type: 'intercity' });
    if (prodCount !== count) {
      console.log(`  MISMATCH ${devAgency.name}: dev=${count} prod=${prodCount}`);
      mismatches++;
    }
  }

  const prodAgencies = await prod.collection('agencies').find({}, { projection: { name: 1 } }).toArray();
  const prodAgencyIds = new Set(prodAgencies.map((a: any) => String(a._id)));
  const prodIcRoutes = await prod.collection('routes').find({ type: 'intercity' }, { projection: { agency: 1 } }).toArray();
  for (const r of prodIcRoutes as any[]) {
    if (!prodAgencyIds.has(String(r.agency))) orphans++;
  }

  console.log(`[verify] agencies compared=${devRouteCounts.size} mismatches=${mismatches} orphan-routes=${orphans}`);
  console.log(`[verify] prod agencies total=${prodAgencies.length} (admin for createdBy: ${prodAdmin ? (prodAdmin as any).name || 'found' : 'none'})`);

  await dev.close();
  await prod.close();
  process.exit(0);
}

main().catch(e => {
  console.error(e);
  process.exit(1);
});
