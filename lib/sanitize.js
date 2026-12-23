'use strict';

const { DEFAULT_SETTINGS, ROW_TEMPLATES } = require('./defaults');

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function coerce(template, value) {
  if (typeof template === 'number') {
    const n = Number(value);
    return Number.isFinite(n) ? n : template;
  }
  if (typeof template === 'boolean') return value === true || value === 'true' || value === 'on' || value === 1;
  if (typeof template === 'string') return value == null ? '' : String(value).slice(0, 20000);
  return template;
}

// Shapes incoming settings to match the defaults: same keys, same types.
// Anything unknown is dropped.
function sanitizeSettings(input, defaults = DEFAULT_SETTINGS, path = '') {
  if (isPlainObject(defaults)) {
    const src = isPlainObject(input) ? input : {};
    const out = {};
    for (const key of Object.keys(defaults)) {
      const p = path ? `${path}.${key}` : key;
      out[key] = key in src ? sanitizeSettings(src[key], defaults[key], p) : structuredClone(defaults[key]);
    }
    return out;
  }
  if (Array.isArray(defaults)) {
    const list = Array.isArray(input) ? input : [];
    const rowTemplate = ROW_TEMPLATES[path] || defaults[0];
    if (isPlainObject(rowTemplate)) return list.slice(0, 500).map((row) => sanitizeSettings(row, rowTemplate, `${path}[]`));
    return list.slice(0, 500).map((v) => coerce(typeof rowTemplate === 'number' ? 0 : '', v)).filter((v) => v !== '');
  }
  return coerce(defaults, input);
}

// Rules the generated form can't enforce by itself.
function validateSettings(s) {
  const errors = [];
  const ids = (list, label) => {
    const seen = new Set();
    for (const row of list) {
      if (!row.id) errors.push(`Every row in ${label} needs an id.`);
      else if (!/^[a-z0-9_-]+$/i.test(row.id)) errors.push(`${label}: id "${row.id}" may only use letters, numbers, - and _.`);
      else if (seen.has(row.id)) errors.push(`${label}: id "${row.id}" is used twice.`);
      seen.add(row.id);
    }
  };
  ids(s.materials, 'Materials');
  ids(s.finishes, 'Finishes');
  ids(s.shipping.options, 'Shipping options');
  if (s.shipping.options.some((o) => o.id === 'pickup')) errors.push('Shipping options: the id "pickup" is reserved for local pickup.');
  if (!s.materials.some((m) => m.enabled)) errors.push('Enable at least one material.');
  if (!s.infillOptions.length) errors.push('Add at least one infill option.');
  if (!s.layerHeights.length) errors.push('Add at least one layer height.');
  for (const m of s.materials) {
    if (!(m.densityGcm3 > 0)) errors.push(`Material ${m.name || m.id}: density must be above 0.`);
    if (!(m.speedMultiplier > 0)) errors.push(`Material ${m.name || m.id}: speed multiplier must be above 0.`);
  }
  for (const l of s.layerHeights) if (!(l.mm > 0)) errors.push(`Layer height ${l.label}: mm must be above 0.`);
  for (const i of s.infillOptions) if (i.percent < 0 || i.percent > 100) errors.push(`Infill ${i.label}: percent must be 0 to 100.`);
  if (!(s.printer.volumetricFlowMm3PerSec > 0)) errors.push('Printer: volumetric flow must be above 0.');
  if (!(s.pricing.rushMultiplier >= 1)) errors.push('Pricing: rush multiplier must be 1 or more.');
  if (!s.orders.statuses.includes(s.orders.defaultStatus)) errors.push('Orders: the default status must be one of the statuses.');
  s.quoting.allowedExtensions = s.quoting.allowedExtensions.map((e) => e.toLowerCase().replace(/^\./, '')).filter((e) => ['stl', 'obj', '3mf'].includes(e));
  if (!s.quoting.allowedExtensions.length) errors.push('Quoting: allow at least one of stl, obj, 3mf.');
  if (!['mm', 'cm', 'in'].includes(s.quoting.defaultUnit)) errors.push('Quoting: default unit must be mm, cm or in.');
  // Colors must be color codes like #e0562b, so they can't carry other styling.
  const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
  for (const [section, label] of [['appearance', 'Appearance'], ['announcement', 'Announcement bar']]) {
    for (const [k, v] of Object.entries(s[section])) {
      if (!/Color$/.test(k)) continue;
      s[section][k] = String(v).trim();
      if (!HEX.test(s[section][k])) errors.push(`${label}: ${k.replace(/([A-Z])/g, ' $1').toLowerCase()} must be a color code like #e0562b.`);
    }
  }
  s.phoneAlerts.topic = s.phoneAlerts.topic.trim();
  if (s.phoneAlerts.enabled && !/^[\w-]{8,64}$/.test(s.phoneAlerts.topic)) errors.push('Phone alerts: the topic must be 8 to 64 letters, numbers, - or _.');
  if (s.phoneAlerts.server && !/^https:\/\/[^\s/]+/.test(s.phoneAlerts.server.trim())) errors.push('Phone alerts: the server must start with https://.');
  // discount codes
  const seenCodes = new Set();
  for (const d of s.discounts) {
    d.code = d.code.trim().toUpperCase();
    d.type = d.type.trim().toLowerCase();
    if (!d.code) errors.push('Every discount code needs a code.');
    else if (!/^[A-Z0-9_-]{2,40}$/.test(d.code)) errors.push(`Discount code "${d.code}" may only use letters, numbers, - and _ (2 to 40 characters).`);
    else if (seenCodes.has(d.code)) errors.push(`Discount code ${d.code} is listed twice.`);
    seenCodes.add(d.code);
    if (!['percent', 'amount'].includes(d.type)) errors.push(`Discount code ${d.code}: type must be percent or amount.`);
    if (!(d.value > 0)) errors.push(`Discount code ${d.code}: value must be above 0.`);
    if (d.type === 'percent' && d.value > 100) errors.push(`Discount code ${d.code}: a percent can't be over 100.`);
    for (const key of ['startsOn', 'endsOn']) {
      d[key] = d[key].trim();
      if (d[key] && !/^\d{4}-\d{2}-\d{2}$/.test(d[key])) errors.push(`Discount code ${d.code}: dates look like 2026-12-31.`);
    }
  }

  // payments
  const pay = s.payments;
  pay.stripeSecretKey = pay.stripeSecretKey.trim();
  pay.stripeWebhookSecret = pay.stripeWebhookSecret.trim();
  if (pay.stripeEnabled && !/^(sk|rk)_(live|test)_\w+$/.test(pay.stripeSecretKey)) errors.push('Payments: enter your Stripe secret key (it starts with sk_live_ or sk_test_).');
  if (pay.stripeWebhookSecret && !/^whsec_\w+$/.test(pay.stripeWebhookSecret)) errors.push('Payments: the webhook signing secret starts with whsec_.');
  if (!(pay.unpaidOrderExpiryMinutes >= 30 && pay.unpaidOrderExpiryMinutes <= 1440)) errors.push('Payments: unpaid order expiry must be 30 to 1440 minutes.');

  s.backups.extraFolder = s.backups.extraFolder.trim();
  if (s.backups.extraFolder && !s.backups.extraFolder.startsWith('/')) errors.push('Backups: the extra folder must be a full path starting with /, like /Volumes/Backup/Shop.');
  s.general.publicUrl = s.general.publicUrl.trim().replace(/\/+$/, '');
  if (s.general.publicUrl && !/^https?:\/\/[^\s/]+$/i.test(s.general.publicUrl)) errors.push('General: the public URL looks like https://3dshop.example.com (no path).');
  s.seo.cloudflareAnalyticsToken = String(s.seo.cloudflareAnalyticsToken || '').trim();
  if (s.seo.cloudflareAnalyticsToken && !/^[a-f0-9]{32}$/i.test(s.seo.cloudflareAnalyticsToken)) errors.push('Search engines: the Cloudflare analytics token is the 32-letter code from the snippet, after "token".');
  for (const key of ['awaitingPaymentStatus', 'cancelledStatus']) {
    if (!s.orders.statuses.includes(s.orders[key])) errors.push(`Orders: the ${key === 'cancelledStatus' ? 'cancelled' : 'awaiting payment'} status must be one of the statuses.`);
  }
  for (const r of s.home.reviews) r.rating = Math.min(5, Math.max(1, Math.round(r.rating) || 5));

  const k = s.keychains;
  const known = (list, names) => list.filter((x) => names.includes(String(x).trim().toLowerCase().replace(/\s+/g, '-')));
  k.fonts = known(k.fonts, ['fredoka', 'pacifico', 'bebas-neue', 'lobster', 'righteous']);
  k.shapes = known(k.shapes, ['outline', 'tag', 'pill']);
  if (k.enabled) {
    if (!k.fonts.length) errors.push('Keychains: list at least one font (Fredoka, Pacifico, Bebas Neue, Lobster, Righteous).');
    if (!k.shapes.length) errors.push('Keychains: list at least one shape (Outline, Tag, Pill).');
    if (!String(k.colors).split(',').some((c) => c.trim())) errors.push('Keychains: list at least one color.');
  }
  if (!(k.maxCharacters >= 1 && k.maxCharacters <= 40)) errors.push('Keychains: max characters must be 1 to 40.');
  ids(k.sizes, 'Keychain sizes');
  if (k.sizes.some((z) => z.id === 'custom')) errors.push('Keychain sizes: the id "custom" is reserved for custom sizes.');
  if (k.enabled && !k.sizes.length && !k.allowCustomSize) errors.push('Keychains: add at least one size or allow custom sizes.');
  for (const z of k.sizes) {
    if (!(z.lengthMm >= 20 && z.lengthMm <= 300)) errors.push(`Keychain size ${z.name || z.id}: length must be 20 to 300 mm.`);
    if (!(z.heightMm >= 8 && z.heightMm <= 150)) errors.push(`Keychain size ${z.name || z.id}: height must be 8 to 150 mm.`);
  }
  if (!(k.minLetterHeightMm > 0)) errors.push('Keychains: min letter height must be above 0.');
  if (k.allowCustomSize && !(k.customMinLengthMm >= 20 && k.customMaxLengthMm >= k.customMinLengthMm && k.customMaxLengthMm <= 300)) {
    errors.push('Keychains: custom length needs a min of 20 mm or more and a max between the min and 300 mm.');
  }
  for (const key of ['baseThicknessMm', 'textRaiseMm', 'borderMm', 'holeDiameterMm', 'ringWallMm']) {
    if (!(k[key] > 0 && k[key] <= 300)) errors.push(`Keychains: ${key.replace(/Mm$/, '').replace(/([A-Z])/g, ' $1').toLowerCase()} (mm) must be above 0.`);
  }
  return errors;
}

module.exports = { sanitizeSettings, validateSettings };
