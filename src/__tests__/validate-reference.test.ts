import express from 'express';
import request from 'supertest';
import { sanitizeReferenceCode } from '../middlewares/validate';

const app = express();
app.get('/track/:referenceCode', sanitizeReferenceCode, (_req, res) => {
  res.json({ ok: true });
});

describe('sanitizeReferenceCode', () => {
  it.each([
    'BOK-ABCD-12345678',
    'BOKF73D8MBDMHAQ',
    'VKD-MABC1234-A1B2C3D4',
  ])('accepts the canonical reference %s', async (code) => {
    const res = await request(app).get(`/track/${code}`);
    expect(res.status).toBe(200);
  });

  it.each(['bad code', '<script>', 'AB', 'A'.repeat(33)])(
    'rejects an invalid reference %s',
    async (code) => {
      const res = await request(app).get(
        `/track/${encodeURIComponent(code)}`,
      );
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Invalid reference code format');
    },
  );
});
