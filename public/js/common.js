// Shared by every public page: loads the shop settings, applies the theme,
// draws the header and footer, and keeps the cart in localStorage.

export const $ = (sel, root = document) => root.querySelector(sel);

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// Only allow http(s) and site-relative links in places admins type URLs.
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

export function toast(msg, ms = 2500) {
  const t = document.createElement('div');
  t.className = 'toast';
  t.textContent = msg;
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

// ---------- layout ----------

function applyTheme(s) {
  const a = s.appearance;
  const r = document.documentElement.style;
  r.setProperty('--primary', a.primaryColor);
  r.setProperty('--accent', a.accentColor);
  r.setProperty('--bg', a.backgroundColor);
  r.setProperty('--surface', a.surfaceColor);
  r.setProperty('--text', a.textColor);
  r.setProperty('--muted', a.mutedTextColor);
  r.setProperty('--radius', `${a.borderRadiusPx}px`);
  r.setProperty('--font', a.fontFamily);
  if (a.customCss) {
    const st = document.createElement('style');
    st.textContent = a.customCss;
    document.head.append(st);
  }
  if (safeUrl(a.faviconUrl)) {
    const l = document.createElement('link');
    l.rel = 'icon';
    l.href = safeUrl(a.faviconUrl);
    document.head.append(l);
  }
  const meta = (name, content) => {
    if (!content) return;
    const m = document.createElement('meta');
    m.name = name;
    m.content = content;
    document.head.append(m);
  };
  meta('description', s.seo.metaDescription);
  meta('keywords', s.seo.metaKeywords);
}

function header(s, active) {
  const a = s.announcement;
  const links = [];
  if (s.store.enabled) links.push(['/', s.store.title, 'shop']);
  if (s.quoting.enabled) links.push(['/quote', s.quoting.title, 'quote']);
  links.push(['/cart', `Cart <span id="cart-count" class="cart-count hidden">0</span>`, 'cart']);
  const logo = safeUrl(s.appearance.logoUrl);
  return `
    ${a.enabled ? `<div class="announcement" style="background:${esc(a.backgroundColor)};color:${esc(a.textColor)}">${esc(a.text)}</div>` : ''}
    <header class="site-header"><div class="inner">
      <a class="brand" href="/">${logo ? `<img src="${esc(logo)}" alt="">` : ''}<span>${esc(s.general.siteName)}</span></a>
      <nav class="site-nav">${links.map(([href, label, key]) => `<a href="${href}" class="${key === active ? 'active' : ''}">${key === 'cart' ? label.replace(/^[^<]+/, esc) : esc(label)}</a>`).join('')}</nav>
    </div></header>`;
}

function footer(s) {
  const so = s.social;
  const social = [
    ['Instagram', so.instagramUrl], ['Facebook', so.facebookUrl], ['TikTok', so.tiktokUrl],
    ['YouTube', so.youtubeUrl], ['Etsy', so.etsyUrl], ['X', so.xUrl],
  ].filter(([, u]) => safeUrl(u));
  const g = s.general;
  return `<footer class="site-footer"><div class="inner">
    <div>
      <div><strong>${esc(g.siteName)}</strong> · ${esc(s.appearance.footerText)}</div>
      <div>${[g.contactEmail && `<a href="mailto:${esc(g.contactEmail)}">${esc(g.contactEmail)}</a>`, g.contactPhone && esc(g.contactPhone), g.businessAddress && esc(g.businessAddress)].filter(Boolean).join(' · ')}</div>
    </div>
    <div class="socials">${social.map(([n, u]) => `<a href="${esc(safeUrl(u))}" target="_blank" rel="noopener">${n}</a>`).join('')}<a href="/terms">Terms &amp; policies</a></div>
  </div></footer>`;
}

// Call at the top of every public page. Resolves to the settings, or null if
// the site is in maintenance mode (the page body is replaced).
export async function initPage(active) {
  const s = await getSettings();
  applyTheme(s);
  document.body.insertAdjacentHTML('afterbegin', header(s, active));
  document.body.insertAdjacentHTML('beforeend', footer(s));
  updateCartCount();
  const title = document.title;
  document.title = title ? `${title} · ${s.general.siteName}` : s.general.siteName;
  if (s.general.maintenanceMode) {
    $('main').innerHTML = `<div class="maintenance"><div><h1>${esc(s.general.siteName)}</h1><p class="muted">${esc(s.general.maintenanceMessage)}</p></div></div>`;
    return null;
  }
  return s;
}
