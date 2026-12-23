'use strict';

// Free product listings: a product feed for Google Merchant Center
// (/feeds/google.xml) and the matching structured data on each product page,
// so ready-made prints can show in Google's Shopping tab and in search
// results with their price and stock.

const xml = (v) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const plain = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

function absolute(base, url) {
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  return url.startsWith('/') && !url.startsWith('//') ? base + url : '';
}

// Products that can be listed: active, in a shop that's open.
function listable(s, db) {
  if (!s.store?.enabled) return [];
  return db.products.filter((p) => p.active && Number(p.price) > 0);
}

function facts(s, db, p, base) {
  const inStock = p.stock == null || p.stock > 0;
  const was = Number(p.compareAtPrice) > Number(p.price) ? Number(p.compareAtPrice) : 0;
  const reviews = (db.reviews || []).filter((r) => r.productId === p.id && r.approved);
  return {
    id: p.id,
    title: plain(p.name, 150),
    description: plain(p.description, 5000) || plain(p.name, 150),
    link: `${base}/product?id=${encodeURIComponent(p.id)}`,
    images: (p.images || []).map((u) => absolute(base, u)).filter(Boolean),
    inStock,
    price: Number(was || p.price).toFixed(2),
    salePrice: was ? Number(p.price).toFixed(2) : '',
    currency: s.general.currencyCode || 'USD',
    brand: plain(s.googleShopping?.brand || s.general.siteName, 70),
    category: plain(p.category, 750),
    weightGrams: Number(p.weightGrams) || 0,
    material: plain(p.material, 200),
    color: plain(String(p.colors || '').split(',')[0], 100),
    rating: reviews.length ? Math.round((reviews.reduce((a, r) => a + r.rating, 0) / reviews.length) * 10) / 10 : null,
    reviewCount: reviews.length,
  };
}

function googleFeed(s, db, base) {
  const g = s.googleShopping || {};
  const items = listable(s, db).map((p) => {
    const f = facts(s, db, p, base);
    const tag = (k, v) => (v === '' || v == null ? '' : `    <g:${k}>${xml(v)}</g:${k}>\n`);
    return `  <item>\n${[
      tag('id', f.id),
      tag('title', f.title),
      tag('description', f.description),
      tag('link', f.link),
      tag('image_link', f.images[0]),
      ...f.images.slice(1, 11).map((u) => tag('additional_image_link', u)),
      tag('availability', f.inStock ? 'in_stock' : 'out_of_stock'),
      tag('price', `${f.price} ${f.currency}`),
      f.salePrice ? tag('sale_price', `${f.salePrice} ${f.currency}`) : '',
      tag('condition', 'new'),
      tag('brand', f.brand),
      // Handmade items have no barcode (GTIN) or maker part number.
      tag('identifier_exists', 'no'),
      tag('product_type', f.category),
      tag('google_product_category', g.googleProductCategory),
      f.weightGrams ? tag('shipping_weight', `${f.weightGrams} g`) : '',
      tag('material', f.material),
      tag('color', f.color),
    ].join('')}  </item>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
<channel>
  <title>${xml(s.general.siteName)}</title>
  <link>${xml(`${base}/`)}</link>
  <description>${xml(s.seo?.metaDescription || s.general.tagline || '')}</description>
${items.join('\n')}
</channel>
</rss>
`;
}

// schema.org Product data for a product page, as a <script> tag.
function productJsonLd(s, db, p, base) {
  if (!p || !listable(s, db).includes(p)) return '';
  const f = facts(s, db, p, base);
  const data = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    sku: f.id,
    name: f.title,
    description: f.description,
    ...(f.images.length ? { image: f.images } : {}),
    brand: { '@type': 'Brand', name: f.brand },
    ...(f.category ? { category: f.category } : {}),
    ...(f.material ? { material: f.material } : {}),
    offers: {
      '@type': 'Offer',
      url: f.link,
      priceCurrency: f.currency,
      price: f.salePrice || f.price,
      availability: f.inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
      itemCondition: 'https://schema.org/NewCondition',
    },
    ...(f.reviewCount ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: f.rating, reviewCount: f.reviewCount } } : {}),
  };
  // "<" is escaped so text from the product can't end the script tag.
  return `<script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
}

module.exports = { googleFeed, productJsonLd, listable };
