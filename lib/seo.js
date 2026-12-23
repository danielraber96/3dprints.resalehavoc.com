'use strict';

// Search engines and link previews: sitemap.xml, robots.txt, and the title,
// description and Open Graph tags added to each page before it is sent, so
// links shared in messages and social apps show a proper preview card.

const fs = require('fs');
const path = require('path');
const { stamp } = require('./assets');
const { productJsonLd } = require('./feed');

const PUBLIC = path.join(__dirname, '..', 'public');
const PAGES = {
  '/': 'index.html', '/index': 'index.html', '/index.html': 'index.html',
  '/product': 'product.html', '/product.html': 'product.html',
  '/keychain': 'keychain.html', '/keychain.html': 'keychain.html',
  '/gift-card': 'gift-card.html', '/gift-card.html': 'gift-card.html',
  '/quote': 'quote.html', '/quote.html': 'quote.html',
  '/terms': 'terms.html', '/terms.html': 'terms.html',
  '/cart': 'cart.html', '/cart.html': 'cart.html',
  '/order': 'order.html', '/order.html': 'order.html',
  '/account': 'account.html', '/account.html': 'account.html',
  '/unsubscribe': 'unsubscribe.html',
};
const PRIVATE = new Set(['cart.html', 'order.html', 'account.html', 'unsubscribe.html']);

const cache = new Map();
function template(file) {
  const full = path.join(PUBLIC, file);
  const mtime = fs.statSync(full).mtimeMs;
  const hit = cache.get(file);
  if (hit && hit.mtime === mtime) return hit.html;
  const html = fs.readFileSync(full, 'utf8');
  cache.set(file, { mtime, html });
  return html;
}

const attr = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const clip = (s, n) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };

function absolute(base, url) {
  if (!url || typeof url !== 'string') return '';
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith('/') && !url.startsWith('//')) return base + url;
  return '';
}

function pageInfo(file, s, db, query) {
  const site = s.general.siteName;
  const desc = s.seo.metaDescription;
  switch (file) {
    case 'product.html': {
      const p = db.products.find((x) => x.id === query.id && x.active);
      if (!p) return { title: `${s.store.title} | ${site}`, desc, path: '/product' };
      return { title: `${p.name} | ${site}`, desc: clip(p.description, 200) || desc, image: p.images?.[0], path: `/product?id=${encodeURIComponent(p.id)}`, type: 'product' };
    }
    case 'keychain.html':
      return { title: `${s.keychains.heading || 'Custom keychain'} | ${site}`, desc: clip(s.keychains.intro, 200) || desc, image: s.keychains.gallery?.[0]?.imageUrl, path: '/keychain' };
    case 'gift-card.html':
      return { title: `${s.giftCards?.title || 'Gift cards'} | ${site}`, desc: clip(s.giftCards?.intro, 200) || desc, path: '/gift-card' };
    case 'quote.html':
      return { title: `Instant quote | ${site}`, desc: 'Upload your STL, OBJ or 3MF file and get a price in seconds, with a 3D preview.', path: '/quote' };
    case 'terms.html':
      return { title: `Terms & policies | ${site}`, desc: `Ordering, shipping, returns and privacy at ${site}.`, path: '/terms' };
    case 'cart.html':
      return { title: `Cart | ${site}`, desc, path: '/cart' };
    case 'account.html':
      return { title: `Your account | ${site}`, desc, path: '/account' };
    case 'order.html':
      return { title: `Your order | ${site}`, desc, path: '/order' };
    case 'unsubscribe.html':
      return { title: `Unsubscribe | ${site}`, desc, path: '/unsubscribe' };
    default:
      return { title: s.general.tagline ? `${site} | ${s.general.tagline}` : site, desc, path: '/' };
  }
}

function render(file, s, db, query, base) {
  const info = pageInfo(file, s, db, query);
  const a = s.appearance;
  const image = absolute(base, info.image) || absolute(base, a.ogImageUrl) || absolute(base, a.heroImageUrl) || absolute(base, a.logoUrl);
  const url = base + info.path;
  // Link previews: a 1280-pixel copy of uploaded pictures is plenty.
  const preview = /^.*\/media\/[\w-]+\.(jpe?g|png|webp|avif)$/i.test(image) ? `${image}?w=1280` : image;
  const tags = [
    `<meta name="description" content="${attr(info.desc)}">`,
    s.seo.metaKeywords ? `<meta name="keywords" content="${attr(s.seo.metaKeywords)}">` : '',
    PRIVATE.has(file) ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${attr(url)}">`,
    `<meta property="og:site_name" content="${attr(s.general.siteName)}">`,
    `<meta property="og:type" content="${info.type === 'product' ? 'product' : 'website'}">`,
    `<meta property="og:title" content="${attr(info.title)}">`,
    `<meta property="og:description" content="${attr(info.desc)}">`,
    `<meta property="og:url" content="${attr(url)}">`,
    preview ? `<meta property="og:image" content="${attr(preview)}">` : '',
    `<meta name="twitter:card" content="${image ? 'summary_large_image' : 'summary'}">`,
    a.faviconUrl && absolute(base, a.faviconUrl) ? `<link rel="icon" href="${attr(a.faviconUrl)}">` : '<link rel="icon" href="/favicon.svg" type="image/svg+xml">',
  ].filter(Boolean).join('\n  ');
  const token = String(s.seo.cloudflareAnalyticsToken || '').trim();
  const beacon = /^[a-f0-9]{32}$/i.test(token)
    ? `<script defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "${token}"}'></script>\n`
    : '';
  return stamp(template(file))
    .replace(/<title>[\s\S]*?<\/title>/, `<title>${attr(info.title)}</title>\n  ${tags}`)
    // Room for the header (drawn by common.js), so the page doesn't jump down when it appears.
    .replace('<body>', `<body>\n  <div id="hdr-slot" class="hdr-slot${s.announcement?.enabled ? ' with-ann' : ''}" aria-hidden="true"></div>`)
    .replace('</head>', `${file === 'product.html' ? productJsonLd(s, db, db.products.find((x) => x.id === query.id), base) : ''}</head>`)
    .replace('</body>', `${beacon}</body>`);
}

// Express handler for the pages above. Falls through for anything else.
function pages(getSettings, getDb, baseUrl) {
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const file = PAGES[req.path];
    if (!file) return next();
    try {
      res.type('html').set('Cache-Control', 'no-cache').send(render(file, getSettings(), getDb(), req.query, baseUrl(req)));
    } catch (e) {
      next(e);
    }
  };
}

function sitemap(s, db, base) {
  const urls = ['/'];
  if (s.quoting?.enabled !== false) urls.push('/quote');
  if (s.keychains?.enabled) urls.push('/keychain');
  if (s.store?.enabled && s.giftCards?.enabled) urls.push('/gift-card');
  if (s.store?.enabled) for (const p of db.products) if (p.active) urls.push(`/product?id=${encodeURIComponent(p.id)}`);
  urls.push('/terms');
  const esc = (u) => u.replace(/&/g, '&amp;');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${esc(base + u)}</loc></url>`).join('\n')}\n</urlset>\n`;
}

function robots(base) {
  return `User-agent: *\nDisallow: /admin\nDisallow: /api/\nDisallow: /cart\nDisallow: /order\nDisallow: /account\nDisallow: /unsubscribe\n\nSitemap: ${base}/sitemap.xml\n`;
}

module.exports = { pages, sitemap, robots, render, PAGES };
