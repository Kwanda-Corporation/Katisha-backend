process.env.JWT_SECRET = 'test-secret';
process.env.JWT_REFRESH_SECRET = 'test-refresh-secret';
process.env.JWT_EXPIRY = '1h';
process.env.JWT_REFRESH_EXPIRY = '7d';
process.env.NODE_ENV = 'test';

import express from 'express';
import request from 'supertest';
import mongoose from 'mongoose';
import routes from '../routes';
import User from '../models/User';
import { generateAccessToken } from '../utils/jwt';

let app: express.Express;
let adminToken = '';
let adminId = '';
const MONGO_URI =
  process.env.TEST_MONGO_URI || 'mongodb://localhost:27017/vuduka_tr_test';

beforeAll(async () => {
  await mongoose.connect(MONGO_URI);
  const collections = mongoose.connection.collections;
  for (const key in collections) {
    await collections[key].deleteMany({});
  }
  app = express();
  app.use(express.json());
  app.use('/api', routes);

  const admin = await User.create({
    username: 'tr_admin',
    password: 'hashed-password',
    name: 'Travel Admin',
    phone: '+250788000999',
    role: 'system_admin',
    roles: ['system_admin'],
    isActive: true,
  });
  adminId = admin._id.toString();
  adminToken = generateAccessToken({ userId: adminId, role: 'system_admin' });
}, 30000);

afterAll(async () => {
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
}, 15000);

beforeEach(async () => {
  const collections = mongoose.connection.collections;
  for (const key in collections) {
    if (key === 'users') continue;
    await collections[key].deleteMany({});
  }
});

describe('GET /api/travel-requirements/options', () => {
  it('returns nationalities with flags and the ten destinations', async () => {
    const res = await request(app).get('/api/travel-requirements/options');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    const { nationalities, destinations, disclaimer } = res.body.data;
    expect(Array.isArray(nationalities)).toBe(true);
    expect(nationalities.length).toBeGreaterThan(190);
    const kenya = nationalities.find((n: any) => n.code === 'KE');
    expect(kenya.flag).toBe('🇰🇪');
    expect(kenya.groups).toContain('EAC');
    const tanzania = nationalities.find((n: any) => n.code === 'TZ');
    expect(tanzania.groups).toEqual(expect.arrayContaining(['EAC', 'SADC']));
    expect(destinations.map((d: any) => d.code)).toEqual([
      'RW', 'UG', 'KE', 'TZ', 'CD', 'ZM', 'MW', 'ZW', 'MZ', 'ZA',
    ]);
    expect(disclaimer).toBe(
      'Requirements can change. Confirm on the official immigration website before you travel. Katisha is not responsible for entry refusals.',
    );
  });
});

describe('GET /api/travel-requirements/lookup', () => {
  it('picks the most favourable group when a nationality belongs to several', async () => {
    // Tanzania is EAC + SADC; for Zambia, SADC is visa exempt while EAC pays a visa.
    const res = await request(app).get('/api/travel-requirements/lookup?nationality=TZ&destination=ZM');
    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.groupUsed).toBe('SADC');
    expect(data.requirement.visaNeeded).toBe('No');
    expect(data.requirement.amount).toContain('$0');
  });

  it('returns the five requirement items for Uganda -> DR Congo', async () => {
    const res = await request(app).get('/api/travel-requirements/lookup?nationality=UG&destination=CD');
    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.requirement.passport).toContain('6 months');
    expect(data.requirement.visaNeeded).toBe('Yes');
    expect(data.requirement.howToGet.toLowerCase()).toContain('online');
    expect(data.requirement.amount).toContain('$100');
    expect(data.requirement.yellowFever).toBe('Required');
    expect(data.requirement.officialUrl).toMatch(/^https:\/\//);
    expect(data.disclaimer).toContain('Katisha is not responsible for entry refusals.');
    expect(data.alsoCarry.length).toBeGreaterThan(0);
  });

  it('applies nationality-specific exceptions', async () => {
    // Kenya: Libya and Somalia still need an eTA.
    const somalia = await request(app).get('/api/travel-requirements/lookup?nationality=SO&destination=KE');
    expect(somalia.status).toBe(200);
    expect(somalia.body.data.isException).toBe(true);
    expect(somalia.body.data.requirement.visaNeeded).toBe('Yes');
    expect(somalia.body.data.requirement.amount).toContain('$30');

    // Tanzania: US citizens pay $100.
    const us = await request(app).get('/api/travel-requirements/lookup?nationality=US&destination=TZ');
    expect(us.status).toBe(200);
    expect(us.body.data.isException).toBe(true);
    expect(us.body.data.requirement.amount).toContain('$100');

    // Zambia: Kenya is visa exempt.
    const kenya = await request(app).get('/api/travel-requirements/lookup?nationality=KE&destination=ZM');
    expect(kenya.status).toBe(200);
    expect(kenya.body.data.requirement.visaNeeded).toBe('No');

    // Zimbabwe: UK pays the higher single-entry fee.
    const uk = await request(app).get('/api/travel-requirements/lookup?nationality=GB&destination=ZW');
    expect(uk.status).toBe(200);
    expect(uk.body.data.isException).toBe(true);
    expect(uk.body.data.requirement.amount).toContain('$55');
  });

  it('flags where paying for the visa on arrival is allowed', async () => {
    const lookup = (nat: string, dest: string) =>
      request(app).get(`/api/travel-requirements/lookup?nationality=${nat}&destination=${dest}`);

    // Visa on arrival / pay on arrival is allowed.
    const tanzaniaUS = await lookup('US', 'TZ');
    expect(tanzaniaUS.body.data.requirement.payOnArrival).toBe(true);
    const rwandaUK = await lookup('GB', 'RW');
    expect(rwandaUK.body.data.requirement.payOnArrival).toBe(true);
    const zambiaRwanda = await lookup('RW', 'ZM');
    expect(zambiaRwanda.body.data.requirement.payOnArrival).toBe(true);
    const mozambiqueUK = await lookup('GB', 'MZ');
    expect(mozambiqueUK.body.data.requirement.payOnArrival).toBe(true);
    const malawiRwanda = await lookup('RW', 'MW');
    expect(malawiRwanda.body.data.requirement.payOnArrival).toBe(true);
    const zimbabweUK = await lookup('GB', 'ZW');
    expect(zimbabweUK.body.data.requirement.payOnArrival).toBe(true);

    // Must apply before travel — no pay on arrival.
    const ugandaUK = await lookup('GB', 'UG');
    expect(ugandaUK.body.data.requirement.payOnArrival).toBe(false);
    const kenyaUK = await lookup('GB', 'KE');
    expect(kenyaUK.body.data.requirement.payOnArrival).toBe(false);
    const drcUganda = await lookup('UG', 'CD');
    expect(drcUganda.body.data.requirement.payOnArrival).toBe(false);
    const southAfricaKenya = await lookup('KE', 'ZA');
    expect(southAfricaKenya.body.data.requirement.payOnArrival).toBe(false);
    const southAfricaUK = await lookup('GB', 'ZA');
    expect(southAfricaUK.body.data.requirement.payOnArrival).toBe(false);
  });

  it('uses free visa on arrival for African Union nationals going to Rwanda', async () => {
    const res = await request(app).get('/api/travel-requirements/lookup?nationality=NG&destination=RW');
    expect(res.status).toBe(200);
    expect(res.body.data.requirement.visaNeeded).toBe('Free');
    expect(res.body.data.requirement.amount).toContain('$0');
  });

  it('shows required yellow fever for South Africa by default', async () => {
    const res = await request(app).get('/api/travel-requirements/lookup?nationality=KE&destination=ZA');
    expect(res.status).toBe(200);
    expect(res.body.data.requirement.yellowFever).toBe('Required');
  });

  it('rejects unknown nationalities or destinations', async () => {
    const badNat = await request(app).get('/api/travel-requirements/lookup?nationality=ZZ&destination=KE');
    expect(badNat.status).toBe(400);
    const badDest = await request(app).get('/api/travel-requirements/lookup?nationality=KE&destination=ZZ');
    expect(badDest.status).toBe(400);
  });
});

describe('GET /api/travel-requirements/download', () => {
  it('returns a PDF file', async () => {
    const res = await request(app)
      .get('/api/travel-requirements/download?nationality=KE&destination=ZM')
      .buffer(true)
      .parse((r, callback) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(Buffer.from(c)));
        r.on('end', () => callback(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(res.headers['content-disposition']).toContain('Katisha-Travel-Requirements-KE-to-ZM.pdf');
    const body = res.body as Buffer;
    expect(Buffer.isBuffer(body)).toBe(true);
    expect(body.subarray(0, 4).toString()).toBe('%PDF');
  });
});

describe('GET /api/travel-requirements/destination', () => {
  it('returns all nationality-group rules for a destination', async () => {
    const res = await request(app).get('/api/travel-requirements/destination?destination=ZM');
    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.destination.code).toBe('ZM');
    expect(data.destination.name).toBe('Zambia');
    expect(data.groups.map((g: any) => g.group)).toEqual(['R', 'EAC', 'SADC', 'AF', 'INT']);
    const labels = data.groups.map((g: any) => g.label).join(' | ');
    expect(labels).toContain('East African');
    expect(labels).toContain('Other African');
    expect(labels).toContain('Non-African');
    const eac = data.groups.find((g: any) => g.group === 'EAC');
    expect(eac.requirement.payOnArrival).toBe(true);
    expect(eac.requirement.amount).toContain('$50');
    const sadc = data.groups.find((g: any) => g.group === 'SADC');
    expect(sadc.requirement.visaNeeded).toBe('No');
    expect(data.groups.every((g: any) => g.requirement.officialUrl.startsWith('https://'))).toBe(true);
    expect(data.disclaimer).toContain('Katisha is not responsible for entry refusals.');
    expect(Array.isArray(data.exceptions)).toBe(true);
  });

  it('includes nationality-specific exceptions for the destination', async () => {
    const res = await request(app).get('/api/travel-requirements/destination?destination=KE');
    expect(res.status).toBe(200);
    const codes = res.body.data.exceptions.flatMap((e: any) => e.nationalityCodes);
    expect(codes).toEqual(expect.arrayContaining(['LY', 'SO']));
  });

  it('reflects admin overrides in the all-nationalities view', async () => {
    await request(app)
      .put('/api/travel-requirements/admin')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        destinationCode: 'ZM',
        group: 'INT',
        howToGet: 'Pay ON ARRIVAL or apply online before travel (custom)',
        amount: 'Custom international amount $75',
        feeUsd: 75,
        verify: false,
      });
    const res = await request(app).get('/api/travel-requirements/destination?destination=ZM');
    const intl = res.body.data.groups.find((g: any) => g.group === 'INT');
    expect(intl.isOverridden).toBe(true);
    expect(intl.requirement.amount).toBe('Custom international amount $75');
    expect(intl.requirement.payOnArrival).toBe(true);
  });

  it('rejects unknown destinations', async () => {
    const res = await request(app).get('/api/travel-requirements/destination?destination=ZZ');
    expect(res.status).toBe(400);
  });

  it('downloads the all-nationalities PDF', async () => {
    const res = await request(app)
      .get('/api/travel-requirements/download?destination=ZM')
      .buffer(true)
      .parse((r, callback) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(Buffer.from(c)));
        r.on('end', () => callback(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect(res.headers['content-disposition']).toContain('Katisha-Travel-Requirements-ZM-all-nationalities.pdf');
    expect((res.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
  });
});

describe('Admin travel requirement overrides', () => {
  it('requires a system admin token', async () => {
    const res = await request(app).get('/api/travel-requirements/admin');
    expect(res.status).toBe(401);
  });

  it('lists the destination × group matrix', async () => {
    const res = await request(app)
      .get('/api/travel-requirements/admin')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.destinations).toHaveLength(10);
    expect(res.body.data.destinations[0].groups).toHaveLength(5);
    expect(res.body.data.destinations[0].groups[0].isOverridden).toBe(false);
  });

  it('saves an override, serves it to travellers, and resets to default', async () => {
    const save = await request(app)
      .put('/api/travel-requirements/admin')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        destinationCode: 'ZM',
        group: 'SADC',
        visaNeeded: 'Yes',
        howToGet: 'Apply ONLINE before travel (custom test rule)',
        amount: 'Custom test amount $25',
        feeUsd: 25,
        yellowFever: 'Required',
        verify: false,
      });
    expect(save.status).toBe(200);
    expect(save.body.data.visaNeeded).toBe('Yes');

    const lookup = await request(app).get('/api/travel-requirements/lookup?nationality=ZA&destination=ZM');
    expect(lookup.status).toBe(200);
    expect(lookup.body.data.isOverride).toBe(true);
    expect(lookup.body.data.requirement.amount).toBe('Custom test amount $25');
    expect(lookup.body.data.requirement.yellowFever).toBe('Required');

    const admin = await request(app)
      .get('/api/travel-requirements/admin')
      .set('Authorization', `Bearer ${adminToken}`);
    const zm = admin.body.data.destinations.find((d: any) => d.code === 'ZM');
    const sadc = zm.groups.find((g: any) => g.group === 'SADC');
    expect(sadc.isOverridden).toBe(true);

    const reset = await request(app)
      .delete('/api/travel-requirements/admin/ZM/SADC')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(reset.status).toBe(200);

    const after = await request(app).get('/api/travel-requirements/lookup?nationality=ZA&destination=ZM');
    expect(after.body.data.isOverride).toBe(false);
    expect(after.body.data.requirement.visaNeeded).toBe('No');
    expect(after.body.data.requirement.amount).toContain('$0');
  });

  it('rejects invalid override payloads', async () => {
    const res = await request(app)
      .put('/api/travel-requirements/admin')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ destinationCode: 'ZM', group: 'SADC', visaNeeded: 'Maybe' });
    expect(res.status).toBe(400);
  });
});
