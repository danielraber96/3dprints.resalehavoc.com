// Shared by every public page: loads the shop settings, applies the theme,
// draws the header and footer, exports crisp SVG icons, and keeps the cart in localStorage.

export const $ = (sel, root = document) => root.querySelector(sel);

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// Uniform 1.8px-stroke inline SVGs used across storefront, account and checkout pages.
export const ICONS = {
  brand: '<svg class="svg-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M4 6h16M4 12h16M4 18h10"/></svg>',
  cube: '<svg class="svg-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/></svg>',
  key: '<svg class="svg-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/></svg>',
  gift: '<svg class="svg-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13"/><path d="M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7"/><path d="M7.5 8a2.5 2.5 0 0 1 0-5A4.8 8 0 0 1 12 8a4.8 8 0 0 1 4.5-5 2.5 2.5 0 0 1 0 5"/></svg>',
  user: '<svg class="svg-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
  cart: '<svg class="svg-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="21" r="1"/><circle cx="19" cy="21" r="1"/><path d="M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12"/></svg>',
  upload: '<svg class="svg-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/></svg>',
  layers: '<svg class="svg-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>',
  shield: '<svg class="svg-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
  truck: '<svg class="svg-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 17h4V5H2v12h3"/><path d="M20 17h2v-3.34a4 4 0 0 0-1.17-2.83L19 9h-5v8h1"/><circle cx="7.5" cy="17.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/></svg>',
  box: '<svg class="svg-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>',
  lock: '<svg class="svg-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
  search: '<svg class="svg-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>',
  printer: '<svg class="svg-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>',
  check: '<svg class="svg-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  arrowRight: '<svg class="svg-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>',
  wrench: '<svg class="svg-ic lg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>',
};

// A smaller copy of an uploaded picture (made by the server as WebP).
// Pictures from other websites are used as they are.
export function sized(url, w) {
  return /^\/media\/[\w-]+\.(jpe?g|png|webp|avif)$/i.test(url || '') ? `${url}?w=${w}` : url;
}
// src + srcset for sharp pictures on high-resolution screens.
export function imgAttrs(url, w) {
  const u = safeUrl(url);
  if (!u) return 'src=""';
  if (sized(u, w) === u) return `src="${esc(u)}"`;
  return `src="${esc(sized(u, w))}" srcset="${esc(sized(u, w))} 1x, ${esc(sized(u, w * 2))} 2x"`;
}

export function safeUrl(u) {
  const s = String(u || '').trim();
  return /^(https?:\/\/|\/)/i.test(s) ? s : '';
}

export async function api(url, options = {}) {
  const opts = { ...options };
  if (opts.body && !(opts.body instanceof FormData)) {
    opts.headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(url, opts);
  let data = null;
  try { data = await res.json(); } catch { /* not json */ }
  if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
  return data;
}

let settingsPromise;
export function getSettings() {
  settingsPromise ||= api('/api/public/settings');
  return settingsPromise;
}

// "Ships by" date for a turnaround of `days` working days, as text such as
// "Tue, Jan 6". Same arithmetic as lib/leadtime.js on the server.
export function shipByDate(s, days, { rush = false } = {}) {
  const lead = s.leadTime || {};
  const day = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d, 12); };
  const now = new Date();
  let d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  if (lead.closedUntil && day(lead.closedUntil) > d) d = day(lead.closedUntil);
  const working = (x) => lead.weekends || (x.getDay() !== 0 && x.getDay() !== 6);
  let n = Math.max(0, Math.round((Number(days) || 0) + (rush ? 0 : lead.extraDays || 0)));
  while (n > 0) { d.setDate(d.getDate() + 1); if (working(d)) n -= 1; }
  while (!working(d)) d.setDate(d.getDate() + 1);
  return fmtDay(d);
}
export function fmtDay(d) {
  const date = typeof d === 'string' ? new Date(`${d}T12:00:00`) : d;
  return date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

export function money(v, settings) {
  const g = settings.general;
  try {
    return new Intl.NumberFormat(g.locale || 'en-US', { style: 'currency', currency: g.currencyCode || 'USD' }).format(v);
  } catch {
    return `${g.currencySymbol}${Number(v).toFixed(2)}`;
  }
}

// ---------- cart ----------

const CART_KEY = 'shop_cart_v1';

export function getCart() {
  try { return JSON.parse(localStorage.getItem(CART_KEY)) || []; } catch { return []; }
}

export function setCart(items) {
  localStorage.setItem(CART_KEY, JSON.stringify(items));
  updateCartCount();
}

export function addToCart(item) {
  const cart = getCart();
  if (item.type === 'product') {
    const same = cart.find((i) => i.type === 'product' && i.productId === item.productId && i.color === item.color);
    if (same) same.quantity += item.quantity;
    else cart.push(item);
  } else {
    cart.push(item);
  }
  setCart(cart);
}

function updateCartCount() {
  const el = $('#cart-count');
  if (!el) return;
  const n = getCart().reduce((a, i) => a + (i.type === 'custom' ? 1 : i.quantity), 0);
  el.textContent = n;
  el.classList.toggle('hidden', n === 0);
}

export function toast(msg, ms = 2600) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

// ---------- layout ----------

function luminance(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return 0.5;
  const n = parseInt(m[1], 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

function textOn(hex) {
  const L = luminance(hex);
  return (1.05 / (L + 0.05)) >= ((L + 0.05) / 0.05) * 0.75 ? '#ffffff' : '#161513';
}

export function isDarkColor(hex) {
  return luminance(hex) < 0.35;
}

export function swatchColor(name) {
  const n = String(name || '').toLowerCase().trim();
  if (/clear|transparent|translucent/.test(n)) return 'linear-gradient(135deg,#e8f4ff,#b9d9f5)';
  if (/natural/.test(n)) return '#efe6cf';
  if (/gold/.test(n)) return 'linear-gradient(135deg,#f6d77a,#c79a26)';
  if (/silver/.test(n)) return 'linear-gradient(135deg,#f0f2f5,#a6acb6)';
  if (/rainbow|multi/.test(n)) return 'conic-gradient(#f55,#fb3,#5c5,#39f,#a5f,#f55)';
  const ctx = document.createElement('canvas').getContext('2d');
  for (const c of [n.replace(/\s+/g, ''), n.split(/\s+/).pop()]) {
    ctx.fillStyle = '#010203';
    ctx.fillStyle = c;
    if (ctx.fillStyle !== '#010203') return ctx.fillStyle;
  }
  return '#d9dde4';
}

const hexOr = (c, fallback) => (/^#[0-9a-f]{3,8}$/i.test(String(c || '').trim()) ? String(c).trim() : fallback);

export function applyTheme(s) {
  const a = s.appearance;
  const r = document.documentElement.style;
  r.setProperty('--primary', a.primaryColor);
  r.setProperty('--on-primary', textOn(a.primaryColor));
  r.setProperty('--accent', a.accentColor);
  r.setProperty('--on-accent', textOn(a.accentColor));
  r.setProperty('--bg', a.backgroundColor);
  r.setProperty('--surface', a.surfaceColor);
  r.setProperty('--text', a.textColor);
  r.setProperty('--muted', a.mutedTextColor);
  r.setProperty('--radius', `${a.borderRadiusPx}px`);
  r.setProperty('--font', a.fontFamily);
  document.documentElement.style.colorScheme = isDarkColor(a.backgroundColor) ? 'dark' : 'light';
}

function applyPageExtras(s) {
  const a = s.appearance;
  if (a.customCss) {
    const st = document.createElement('style');
    st.textContent = a.customCss;
    document.head.append(st);
  }
  if (safeUrl(a.faviconUrl) && !document.querySelector('link[rel="icon"]')) {
    const l = document.createElement('link');
    l.rel = 'icon';
    l.href = safeUrl(a.faviconUrl);
    document.head.append(l);
  }
  const meta = (name, content) => {
    if (!content || document.querySelector(`meta[name="${name}"]`)) return;
    const m = document.createElement('meta');
    m.name = name;
    m.content = content;
    document.head.append(m);
  };
  meta('description', s.seo.metaDescription);
  meta('keywords', s.seo.metaKeywords);
  meta('theme-color', a.backgroundColor);
}

function header(s, active) {
  const a = s.announcement;
  const link = (href, label, key) => `<a href="${href}" class="${key === active ? 'active' : ''}">${esc(label)}</a>`;
  const keychains = s.keychains?.enabled;
  const gifts = s.giftCards?.enabled;
  const items = [];
  if (s.store.enabled && (keychains || gifts)) {
    items.push(`<div class="nav-group" id="nav-products">
      <button type="button" class="nav-group-btn ${['shop', 'keychain', 'giftcard'].includes(active) ? 'active' : ''}" aria-expanded="false" aria-haspopup="true" aria-controls="nav-products-menu">${esc(s.store.title)} <span class="caret" aria-hidden="true">▾</span></button>
      <div class="nav-menu" id="nav-products-menu">
        <a href="/#shop" class="${active === 'shop' ? 'active' : ''}">${ICONS.box} <span>${esc(s.home.shopTitle || 'Ready-made prints')}</span></a>
        ${keychains ? `<a href="/keychain" class="${active === 'keychain' ? 'active' : ''}">${ICONS.key} <span>${esc(s.keychains.title)}</span></a>` : ''}
        ${gifts ? `<a href="/gift-card" class="${active === 'giftcard' ? 'active' : ''}">${ICONS.gift} <span>${esc(s.giftCards.title)}</span></a>` : ''}
      </div>
    </div>`);
  } else if (s.store.enabled) {
    items.push(link('/#shop', s.store.title, 'shop'));
  } else if (keychains) {
    items.push(link('/keychain', s.keychains.title, 'keychain'));
  }
  if (s.quoting.enabled) items.push(link('/quote', s.quoting.title, 'quote'));
  const logo = safeUrl(s.appearance.logoUrl);
  const host = (() => { try { return s.general.publicUrl ? new URL(s.general.publicUrl).host : ''; } catch { return ''; } })();
  return `
    ${a.enabled ? `<div class="announcement" style="background:${hexOr(a.backgroundColor, 'var(--text)')};color:${hexOr(a.textColor, 'var(--bg)')}">${esc(a.text)}</div>` : ''}
    <header class="site-header"><div class="inner">
      <a class="brand" href="/">${logo ? `<img ${imgAttrs(logo, 160)} alt="">` : `<span class="mark" aria-hidden="true">${ICONS.brand}</span>`}<span><span>${esc(s.general.siteName)}</span>${host ? `<span class="brand-sub">${esc(host)}</span>` : ''}</span></a>
      <button class="nav-toggle" id="nav-toggle" aria-expanded="false" aria-controls="site-nav">Menu</button>
      <nav class="site-nav" id="site-nav">
        ${items.join('')}
        ${s.customers?.accountsEnabled ? `<a href="/account" class="${active === 'account' ? 'active' : ''}">${ICONS.user}<span>Account</span></a>` : ''}
        <a href="/cart" class="cart-link ${active === 'cart' ? 'active' : ''}">${ICONS.cart}<span>Cart</span><span id="cart-count" class="cart-count hidden">0</span></a>
      </nav>
    </div></header>`;
}

function footer(s) {
  const so = s.social;
  const social = [
    ['Instagram', so.instagramUrl], ['Facebook', so.facebookUrl], ['TikTok', so.tiktokUrl],
    ['YouTube', so.youtubeUrl], ['Etsy', so.etsyUrl], ['X', so.xUrl],
  ].filter(([, u]) => safeUrl(u));
  const g = s.general;
  const contact = [
    g.contactEmail && `<li><a href="mailto:${esc(g.contactEmail)}">${esc(g.contactEmail)}</a></li>`,
    g.contactPhone && `<li><a href="tel:${esc(g.contactPhone.replace(/[^\d+]/g, ''))}">${esc(g.contactPhone)}</a></li>`,
    g.businessAddress && `<li>${esc(g.businessAddress)}</li>`,
  ].filter(Boolean).join('');
  return `<footer class="site-footer"><div class="inner">
    ${s.newsletter?.enabled ? `<div class="news-signup">
      <div><h2>${esc(s.newsletter.title)}</h2><p>${esc(s.newsletter.text)}</p></div>
      <form id="news-form" novalidate>
        <label class="sr-only" for="news-email">Email address</label>
        <input id="news-email" type="email" autocomplete="email" placeholder="you@example.com" required>
        <input class="hp" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">
        <button class="btn dark" type="submit">${esc(s.newsletter.buttonText || 'Sign up')}</button>
        <div class="news-out" role="status"></div>
      </form>
    </div>` : ''}
    <div>
      <h2 class="footer-brand">${esc(g.siteName)}</h2>
      <p style="margin:0;max-width:36ch">${esc(s.appearance.footerText)}</p>
      ${social.length ? `<div class="socials">${social.map(([n, u]) => `<a href="${esc(safeUrl(u))}" target="_blank" rel="noopener">${n}</a>`).join('')}</div>` : ''}
    </div>
    <div>
      <h2>Print Services</h2>
      <ul>
        ${s.store.enabled ? `<li><a href="/#shop">${esc(s.store.title)}</a></li>` : ''}
        ${s.quoting.enabled ? `<li><a href="/quote">${esc(s.quoting.title)}</a></li>` : ''}
        ${s.keychains?.enabled ? `<li><a href="/keychain">${esc(s.keychains.title)}</a></li>` : ''}
        ${s.giftCards?.enabled ? `<li><a href="/gift-card">${esc(s.giftCards.title)}</a></li>` : ''}
        <li><a href="/cart">Cart</a></li>
      </ul>
    </div>
    <div>
      <h2>Customer &amp; Info</h2>
      <ul>
        ${s.customers?.accountsEnabled ? '<li><a href="/account">Your account</a></li>' : ''}
        ${contact}
        <li><a href="/terms">Terms &amp; policies</a></li>
      </ul>
    </div>
    <div class="fine"><span>© ${new Date().getFullYear()} ${esc(g.siteName)}</span><span class="mono">STL · OBJ · 3MF · Made to order</span></div>
  </div></footer>`;
}

export function galleryHtml(items) {
  const ok = (items || []).filter((g) => safeUrl(g.imageUrl));
  if (!ok.length) return '';
  return `<div class="gallery">${ok.map((g) => `<figure><button type="button" data-full="${esc(sized(safeUrl(g.imageUrl), 1600))}" data-caption="${esc(g.caption || '')}" aria-label="View photo${g.caption ? `: ${esc(g.caption)}` : ''}"><img ${imgAttrs(g.imageUrl, 320)} alt="${esc(g.caption || '')}" loading="lazy"></button>${g.caption ? `<figcaption>${esc(g.caption)}</figcaption>` : ''}</figure>`).join('')}</div>`;
}

export function wireGalleries(root = document) {
  root.querySelectorAll('.gallery button[data-full]').forEach((b) => b.addEventListener('click', () => {
    let d = document.getElementById('lightbox');
    if (!d) {
      d = document.createElement('dialog');
      d.id = 'lightbox';
      d.className = 'lightbox';
      d.innerHTML = '<button class="close" type="button" aria-label="Close">×</button><img alt=""><p></p>';
      d.addEventListener('click', (e) => { if (e.target === d || e.target.classList.contains('close')) d.close(); });
      document.body.append(d);
    }
    d.querySelector('img').src = b.dataset.full;
    d.querySelector('img').alt = b.dataset.caption;
    d.querySelector('p').textContent = b.dataset.caption;
    d.showModal();
  }));
}

export function reviewsHtml(reviews) {
  return `<div class="reviews">${reviews.filter((r) => r.text).map((r) => {
    const n = Math.min(5, Math.max(1, Math.round(Number(r.rating) || 5)));
    return `<figure class="card review"><div class="stars" role="img" aria-label="${n} out of 5 stars">${'★'.repeat(n)}${'☆'.repeat(5 - n)}</div>
      <blockquote>“${esc(r.text)}”</blockquote><figcaption>${esc(r.name || 'A happy customer')}${r.location ? ` · ${esc(r.location)}` : ''}</figcaption></figure>`;
  }).join('')}</div>`;
}

export async function initPage(active, { waitFor } = {}) {
  const s = await getSettings();
  if (waitFor) await Promise.race([Promise.resolve(waitFor).catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
  requestAnimationFrame(() => document.body.classList.add('ready'));
  applyTheme(s);
  applyPageExtras(s);
  const slot = document.getElementById('hdr-slot');
  if (slot) slot.outerHTML = header(s, active);
  else document.body.insertAdjacentHTML('afterbegin', header(s, active));
  document.body.insertAdjacentHTML('beforeend', footer(s));
  updateCartCount();
  const sub = new URLSearchParams(location.search).get('subscribed');
  if (sub) {
    setTimeout(() => toast(sub === '1' ? 'You are on the list. Thanks for signing up.' : 'That confirmation link did not work. Please sign up again.', 5000), 300);
    history.replaceState(null, '', location.pathname);
  }
  $('#news-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    const out = f.querySelector('.news-out');
    const email = $('#news-email').value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { out.textContent = 'Please enter a valid email address.'; return; }
    f.querySelector('button').disabled = true;
    try {
      const r = await api('/api/subscribe', { method: 'POST', body: { email, website: f.querySelector('.hp').value } });
      f.innerHTML = r.confirm
        ? '<p class="ok-text" style="margin:0">Almost done — check your inbox and click the link to confirm.</p>'
        : '<p class="ok-text" style="margin:0">Subscribed. Thanks for joining.</p>';
    } catch (err) {
      out.textContent = err.message;
      f.querySelector('button').disabled = false;
    }
  });
  const toggle = $('#nav-toggle');
  toggle?.addEventListener('click', () => {
    const open = $('#site-nav').classList.toggle('open');
    toggle.setAttribute('aria-expanded', String(open));
  });
  const group = $('#nav-products');
  if (group) {
    const btn = group.querySelector('.nav-group-btn');
    const setOpen = (open) => { group.classList.toggle('open', open); btn.setAttribute('aria-expanded', String(open)); };
    btn.addEventListener('click', () => setOpen(!group.classList.contains('open')));
    document.addEventListener('click', (e) => { if (!group.contains(e.target)) setOpen(false); });
    group.addEventListener('keydown', (e) => { if (e.key === 'Escape') { setOpen(false); btn.focus(); } });
    group.addEventListener('focusout', (e) => { if (!group.contains(e.relatedTarget)) setOpen(false); });
    group.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => setOpen(false)));
  }
  const title = document.title;
  document.title = title ? `${title} · ${s.general.siteName}` : s.general.siteName;
  if (s.general.maintenanceMode) {
    $('main').className = '';
    $('main').innerHTML = `<div class="maintenance"><div><div class="empty" style="border-style:solid;max-width:460px"><div class="big-icon">${ICONS.wrench}</div><h1>${esc(s.general.siteName)}</h1><p class="muted" style="margin:0">${esc(s.general.maintenanceMessage)}</p></div></div></div>`;
    return null;
  }
  return s;
}

// ---------- shipping address in parts (cart and account page) ----------

const US_STATES = { AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah', VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming', PR: 'Puerto Rico', GU: 'Guam', VI: 'U.S. Virgin Islands', AS: 'American Samoa', MP: 'Northern Mariana Islands', AA: 'Armed Forces Americas', AE: 'Armed Forces Europe', AP: 'Armed Forces Pacific' };

export function addressFieldsHtml(legend) {
  return `<legend>${esc(legend)}</legend>
  <div class="field"><label for="a-line1">Street address</label><input id="a-line1" autocomplete="shipping address-line1"></div>
  <div class="field"><label for="a-line2">Apartment, suite, etc. <span class="muted">(optional)</span></label><input id="a-line2" autocomplete="shipping address-line2"></div>
  <div class="field"><label for="a-city">City</label><input id="a-city" autocomplete="shipping address-level2"></div>
  <div class="addr-row">
    <div class="field"><label for="a-state">State</label><select id="a-state" autocomplete="shipping address-level1"></select><input id="a-state-text" class="hidden" autocomplete="shipping address-level1" aria-label="State or province"></div>
    <div class="field"><label for="a-zip" id="a-zip-label">ZIP code</label><input id="a-zip" autocomplete="shipping postal-code" inputmode="numeric"></div>
  </div>
  <div class="field"><label for="a-country">Country</label><input id="a-country" autocomplete="shipping country-name" value="United States"></div>`;
}

export function wireAddress() {
  $('#a-state').innerHTML = '<option value="">Choose…</option>' + Object.entries(US_STATES).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
  const isUS = () => /^(us|usa|u\.s\.a?\.?|united states( of america)?)?$/i.test($('#a-country').value.trim());
  function countryChanged() {
    const us = isUS();
    $('#a-state').classList.toggle('hidden', !us);
    $('#a-state-text').classList.toggle('hidden', us);
    $('label[for="a-state"], label[for="a-state-text"]').textContent = us ? 'State' : 'State / province';
    $('label[for="a-state"], label[for="a-state-text"]').htmlFor = us ? 'a-state' : 'a-state-text';
    $('#a-zip-label').textContent = us ? 'ZIP code' : 'Postal code';
    $('#a-zip').inputMode = us ? 'numeric' : 'text';
  }
  $('#a-country').addEventListener('input', countryChanged);
  return {
    get: () => ({
      line1: $('#a-line1').value, line2: $('#a-line2').value, city: $('#a-city').value,
      state: isUS() ? $('#a-state').value : $('#a-state-text').value, zip: $('#a-zip').value, country: $('#a-country').value,
    }),
    set(p) {
      if (!p) return;
      $('#a-line1').value = p.line1 || ''; $('#a-line2').value = p.line2 || ''; $('#a-city').value = p.city || '';
      $('#a-zip').value = p.zip || ''; $('#a-country').value = p.country || 'United States';
      countryChanged();
      if (isUS()) $('#a-state').value = p.state || ''; else $('#a-state-text').value = p.state || '';
    },
    filled: () => Boolean($('#a-line1').value || $('#a-city').value || $('#a-zip').value),
  };
}
