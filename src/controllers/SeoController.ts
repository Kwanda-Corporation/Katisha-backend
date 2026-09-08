import { Request, Response } from 'express';
import Route from '../models/Route';
import Agency from '../models/Agency';
import { env } from '../config/env';

const BASE_URL = env.frontendUrl.replace(/\/$/, '');

function xmlEscape(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function slugify(s: string): string {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function urlTag(loc: string, lastmod?: string): string {
  return `  <url>\n    <loc>${xmlEscape(loc)}</loc>${lastmod ? `\n    <lastmod>${lastmod}</lastmod>` : ''}\n    <changefreq>weekly</changefreq>\n    <priority>0.8</priority>\n  </url>`;
}

const LANGS = [
  { hreflang: 'rw', code: 'kin' },
  { hreflang: 'sw', code: 'sw' },
  { hreflang: 'fr', code: 'fr' },
];

function hreflangTag(baseUrl: string, path: string): string {
  const lines = [
    `    <xhtml:link rel="alternate" hreflang="en" href="${baseUrl}${path}" />`,
  ];
  for (const l of LANGS) {
    lines.push(`    <xhtml:link rel="alternate" hreflang="${l.hreflang}" href="${baseUrl}${path}?lang=${l.code}" />`);
  }
  return lines.join('\n');
}

function staticUrlTag(baseUrl: string, path: string, lastmod: string, priority: string, freq: string, withHreflang = false): string {
  return [
    '  <url>',
    `    <loc>${baseUrl}${path}</loc>`,
    `    <lastmod>${lastmod}</lastmod>`,
    `    <changefreq>${freq}</changefreq>`,
    `    <priority>${priority}</priority>`,
    withHreflang ? hreflangTag(baseUrl, path) : '',
    '  </url>',
  ].filter(Boolean).join('\n');
}

export async function getSitemap(_req: Request, res: Response) {
  try {
    const [routes, agencies] = await Promise.all([
      Route.find({ status: 'active' })
        .select('origin destination via updatedAt')
        .lean(),
      Agency.find({ status: 'active' }).select('name updatedAt').lean(),
    ]);

    const urls: string[] = [];
    const now = new Date().toISOString().slice(0, 10);

    const staticPages: { loc: string; priority: string; freq: string; hreflang?: boolean }[] = [
      { loc: '/', priority: '1.0', freq: 'weekly', hreflang: true },
      { loc: '/welcome', priority: '0.9', freq: 'monthly' },
      { loc: '/book', priority: '0.9', freq: 'daily', hreflang: true },
      { loc: '/guide', priority: '0.7', freq: 'weekly', hreflang: true },
    ];
    for (const p of staticPages) {
      urls.push(staticUrlTag(BASE_URL, p.loc, now, p.priority, p.freq, p.hreflang));
    }

    const seenRoutes = new Set<string>();
    const routeEntries: string[] = [];
    for (const r of routes) {
      // Only the destination page is canonical per route. Via-town variants
      // (e.g. /bus/kigali-to-gatuna) are near-duplicates that live on the
      // destination page and are redirected there client-side, so they must
      // not appear in the sitemap.
      if (!r.destination) continue;
      const key = `${slugify(r.origin)}-to-${slugify(r.destination)}`;
      if (seenRoutes.has(key)) continue;
      seenRoutes.add(key);
      const lastmod = r.updatedAt ? new Date(r.updatedAt).toISOString().slice(0, 10) : now;
      routeEntries.push(urlTag(`${BASE_URL}/bus/${key}`, lastmod));
    }
    urls.push(...routeEntries);

    for (const a of agencies) {
      const lastmod = a.updatedAt ? new Date(a.updatedAt).toISOString().slice(0, 10) : now;
      urls.push(urlTag(`${BASE_URL}/agency/${a._id}/${slugify(a.name)}`, lastmod));
    }

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.join('\n')}\n</urlset>`;

    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    return res.send(xml);
  } catch (error: any) {
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    return res.status(500).send('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>');
  }
}
