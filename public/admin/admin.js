import { api, esc, applyTheme, sized, $ } from '/js/common.js';

const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
let publicSettings = null;

const fmtMoney = (v) => {
  const g = publicSettings?.general || { locale: 'en-US', currencyCode: 'USD' };
  try { return new Intl.NumberFormat(g.locale, { style: 'currency', currency: g.currencyCode }).format(v); } catch { return Number(v).toFixed(2); }
};
const fmtDate = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const fmtSize = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.ceil(b / 1024)} KB`);

function flash(el, msg, kind = 'ok') {
  el.innerHTML = msg ? `<div class="notice ${kind}" style="white-space:pre-line">${esc(msg)}</div>` : '';
}

// Wraps api() so a timed-out session sends you back to the login screen.
async function call(url, opts) {
  try {
    return await api(url, opts);
  } catch (e) {
    if (/log in/i.test(e.message)) showAuth();
    throw e;
  }
}

// ======================= auth =======================

async function start() {
  // The admin area uses the same colors and font as the shop.
  try { applyTheme(await api('/api/public/settings')); } catch { /* defaults */ }
  const st = await api('/api/admin/status');
  if (st.loggedIn) return showApp();
  showAuth(st);
}

async function showAuth(st) {
  st ||= await api('/api/admin/status');
  $('#app').classList.add('hidden');
  $('#auth').classList.remove('hidden');
  const setup = st.setupNeeded;
  $('#auth-title').textContent = setup ? 'Create your admin account' : 'Admin login';
  $('#auth-intro').textContent = setup
    ? (st.setupNeedsCode
      ? 'Create the admin account. Enter the setup code shown in the Terminal window where the site is running, then pick a password of at least 10 characters.'
      : 'This account is the only way into the settings. Pick a password of at least 10 characters.')
    : '';
  $('#setupcode-row').classList.toggle('hidden', !(setup && st.setupNeedsCode));
  $('#password2-row').classList.toggle('hidden', !setup);
  $('#auth-submit').textContent = setup ? 'Create account' : 'Log in';
  $('#auth-submit').disabled = setup && !st.setupAllowedHere;
  $('#password').autocomplete = setup ? 'new-password' : 'current-password';

  let needCode = false;
  const codeMode = (on) => {
    needCode = on;
    $('#code-row').classList.toggle('hidden', !on);
    // Hidden fields must not stay required, or the browser blocks the form.
    for (const id of ['#username', '#password']) { $(id).closest('.field').classList.toggle('hidden', on); $(id).required = !on; }
    $('#code').required = on;
    $('#auth-submit').textContent = on ? 'Confirm' : 'Log in';
    $('#auth-intro').textContent = on ? 'Two-step login is on. Open your authenticator app and type the 6-digit code for this shop.' : '';
    if (on) $('#code').focus();
  };
  codeMode(false);
  $('#auth-submit').textContent = setup ? 'Create account' : 'Log in';

  $('#auth-form').onsubmit = async (e) => {
    e.preventDefault();
    flash($('#auth-error'), '');
    if (needCode) {
      try {
        const r = await api('/api/admin/login/code', { method: 'POST', body: { code: $('#code').value } });
        $('#code').value = '';
        codeMode(false);
        if (r.recoveryLeft <= 2) alert(`You have ${r.recoveryLeft} recovery code${r.recoveryLeft === 1 ? '' : 's'} left. Make new ones under Account & users.`);
        showApp();
      } catch (err) {
        flash($('#auth-error'), err.message, 'error');
        if (/too long/.test(err.message)) codeMode(false);
      }
      return;
    }
    const body = { username: $('#username').value.trim(), password: $('#password').value, setupCode: $('#setupcode').value };
    try {
      if (setup) {
        if (body.password !== $('#password2').value) throw new Error('The passwords do not match.');
        await api('/api/admin/setup', { method: 'POST', body });
      } else {
        const r = await api('/api/admin/login', { method: 'POST', body });
        if (r.needCode) {
          $('#password').value = '';
          codeMode(true);
          return;
        }
      }
      $('#password').value = '';
      $('#password2').value = '';
      showApp();
    } catch (err) {
      flash($('#auth-error'), err.message, 'error');
    }
  };
}

async function showApp() {
  $('#auth').classList.add('hidden');
  $('#app').classList.remove('hidden');
  publicSettings = await api('/api/public/settings');
  const tab = location.hash.slice(1) || 'orders';
  openTab(TABS[tab] ? tab : 'orders');
}

$('#logout').addEventListener('click', async () => {
  await api('/api/admin/logout', { method: 'POST' });
  location.hash = '';
  showAuth();
});

// ======================= tabs =======================

const TABS = { dashboard: renderDashboard, orders: renderOrders, queue: renderQueue, inbox: renderInbox, products: renderProducts, giftcards: renderGiftCards, customers: renderCustomers, uploads: renderUploads, settings: renderSettings, account: renderAccount };
let leaveGuard = null; // returns true if it's OK to leave the current tab

function openTab(name) {
  if (leaveGuard && !leaveGuard()) return;
  leaveGuard = null;
  for (const b of $$('.admin-nav button[data-tab]')) b.classList.toggle('on', b.dataset.tab === name);
  history.replaceState(null, '', `#${name}`);
  window.onbeforeunload = null;
  // A fresh element drops the previous tab's event listeners.
  const old = $('#view');
  const view = old.cloneNode(false);
  old.replaceWith(view);
  window.scrollTo(0, 0);
  $('#view').innerHTML = '<p class="muted">Loading…</p>';
  TABS[name]().catch((e) => { $('#view').innerHTML = `<div class="notice error">${esc(e.message)}</div>`; });
}
for (const b of $$('.admin-nav button[data-tab]')) b.addEventListener('click', () => openTab(b.dataset.tab));

// ======================= orders =======================

// Downloads orders as a spreadsheet for Pirate Ship (Ship → Import spreadsheet).
async function pirateShip(id) {
  const res = await fetch(`/api/admin/orders/pirateship.csv${id ? `?ids=${encodeURIComponent(id)}` : ''}`);
  if (!res.ok) {
    const msg = (await res.json().catch(() => null))?.error || 'The export failed.';
    alert(msg);
    return false;
  }
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = (res.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/)?.[1] || 'pirateship.csv';
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  const n = Number(res.headers.get('X-Orders')) || 0;
  const unsure = Number(res.headers.get('X-Unsure-Addresses')) || 0;
  alert(`Exported ${n} order${n === 1 ? '' : 's'}. In Pirate Ship, go to Ship → Import spreadsheet and upload the file.${unsure ? `\n\n${unsure} older address${unsure === 1 ? ' was' : 'es were'} typed as one block and couldn't be split into street, city and ZIP. Pirate Ship will ask you to fix ${unsure === 1 ? 'it' : 'them'}.` : ''}`);
  return true;
}

const PAY_LABELS = { paid: ['Paid', 'ok'], due: ['Payment due', 'warn'], unpaid: ['Not paid yet', 'warn'], refunded: ['Refunded', ''], expired: ['Not paid', 'bad'] };
function payBadge(o) {
  const p = o.payment || { method: 'invoice', status: 'due' };
  const [label, cls] = PAY_LABELS[p.status] || [p.status, ''];
  return `<span class="badge pay ${cls}">${p.method === 'card' ? '💳 ' : ''}${esc(label)}${p.status === 'paid' && p.refunded ? ' (part refunded)' : ''}</span>`;
}

async function renderOrders() {
  const [orders, full] = await Promise.all([call('/api/admin/orders'), call('/api/admin/settings')]);
  const statuses = full.settings.orders.statuses;
  const carriers = full.settings.orders.carriers || [];
  const notif = full.settings.notifications;
  const emailsOn = notif.emailEnabled && notif.emailCustomerOnStatusChange;
  const v = $('#view');
  v.innerHTML = `
    <div class="head"><h1>Orders</h1>
      <input id="o-search" type="search" placeholder="Search orders" style="max-width:240px">
      <select id="o-status" style="max-width:200px"><option value="">All statuses</option>${statuses.map((s) => `<option>${esc(s)}</option>`).join('')}</select>
      <a class="btn secondary small" href="/api/admin/orders.csv">Export CSV</a>
      <button class="btn small" id="o-pirate" title="Paid orders that still have to ship and were not exported yet, as a spreadsheet for Pirate Ship">Pirate Ship export</button>
      <label class="btn secondary small upload-btn" title="Upload the shipments spreadsheet from Pirate Ship to fill in tracking numbers">Import tracking<input type="file" accept=".csv,text/csv" hidden id="o-track-file"></label>
    </div>
    <div id="o-import"></div>
    <div class="bulk-bar hidden" id="o-bulk">
      <strong id="o-bulk-n"></strong>
      <select id="o-bulk-status" aria-label="New status">${statuses.map((s) => `<option>${esc(s)}</option>`).join('')}</select>
      <label class="check" style="margin:0"><input type="checkbox" id="o-bulk-email" ${emailsOn ? 'checked' : 'disabled'}> Email customers${emailsOn ? '' : ' (email is off)'}</label>
      <button class="btn small" id="o-bulk-go">Change status</button>
      <button class="btn secondary small" id="o-bulk-clear">Clear</button>
      <span id="o-bulk-msg" class="muted"></span>
    </div>
    <div class="wrap-x"><table class="list"><thead><tr><th style="width:34px"><input type="checkbox" id="o-all" aria-label="Select all shown"></th><th>Order</th><th>Date</th><th>Customer</th><th>Items</th><th>Total</th><th>Status</th></tr></thead><tbody id="o-rows"></tbody></table></div>
    <div id="o-detail"></div>`;

  const rows = () => {
    const q = $('#o-search').value.toLowerCase();
    const st = $('#o-status').value;
    const list = orders.filter((o) => (!st || o.status === st) && (!q || JSON.stringify([o.number, o.customer]).toLowerCase().includes(q)));
    shown = list;
    $('#o-rows').innerHTML = list.length ? list.map((o) => `
      <tr class="click ${picked.has(o.id) ? 'picked' : ''}" data-id="${o.id}">
        <td class="pick"><input type="checkbox" data-pick="${o.id}" ${picked.has(o.id) ? 'checked' : ''} aria-label="Select ${esc(o.number)}"></td>
        <td><strong>${esc(o.number)}</strong></td>
        <td>${fmtDate(o.createdAt)}</td>
        <td>${esc(o.customer.name)}<div class="muted" style="font-size:.85rem">${esc(o.customer.email)}</div></td>
        <td>${o.items.reduce((a, i) => a + i.quantity, 0)}${o.items.some((i) => i.type === 'custom') ? ' <span class="badge">custom</span>' : ''}${o.items.some((i) => i.type === 'keychain') ? ' <span class="badge">keychain</span>' : ''}</td>
        <td>${fmtMoney(o.totals.total)}<div>${payBadge(o)}</div></td>
        <td><span class="status-pill">${esc(o.status)}</span></td>
      </tr>`).join('') : '<tr><td colspan="7" class="muted">No orders yet.</td></tr>';
    $('#o-all').checked = list.length > 0 && list.every((o) => picked.has(o.id));
    bulkBar();
  };
  // Picking several orders to change their status at once.
  const picked = new Set();
  let shown = [];
  function bulkBar() {
    $('#o-bulk').classList.toggle('hidden', picked.size === 0);
    $('#o-bulk-n').textContent = `${picked.size} selected`;
  }
  $('#o-all').addEventListener('change', (e) => {
    for (const o of shown) { if (e.target.checked) picked.add(o.id); else picked.delete(o.id); }
    rows();
  });
  $('#o-bulk-clear').addEventListener('click', () => { picked.clear(); rows(); });
  $('#o-bulk-go').addEventListener('click', async () => {
    const status = $('#o-bulk-status').value;
    const list = orders.filter((o) => picked.has(o.id) && o.status !== status);
    if (!list.length) { $('#o-bulk-msg').textContent = `They are all ${status} already.`; return; }
    if (!confirm(`Change ${list.length} order${list.length === 1 ? '' : 's'} to "${status}"?${$('#o-bulk-email').checked ? ' Customers get the status email if it is on for this status.' : ''}`)) return;
    $('#o-bulk-go').disabled = true;
    let done = 0;
    const failed = [];
    for (const o of list) {
      $('#o-bulk-msg').textContent = `Updating ${done + 1} of ${list.length}…`;
      try {
        Object.assign(o, await call(`/api/admin/orders/${encodeURIComponent(o.id)}`, { method: 'PUT', body: { status, notifyCustomer: $('#o-bulk-email').checked } }));
        done += 1;
      } catch (err) { failed.push(`${o.number}: ${err.message}`); }
    }
    $('#o-bulk-go').disabled = false;
    picked.clear();
    rows();
    $('#o-detail').innerHTML = '';
    if (failed.length) alert(`Updated ${done}. These failed:\n${failed.join('\n')}`);
    else flash($('#o-import'), `Updated ${done} order${done === 1 ? '' : 's'} to "${status}".`);
  });

  // Tracking numbers from Pirate Ship's shipments spreadsheet.
  $('#o-track-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const box = $('#o-import');
    let r;
    try {
      r = await call('/api/admin/tracking-import/preview', { method: 'POST', body: { csv: await file.text() } });
    } catch (err) { flash(box, err.message, 'error'); return; }
    const todo = r.matches.filter((m) => !m.already);
    box.innerHTML = `<div class="panel" style="margin-bottom:18px">
      <h2 style="margin-top:0">Tracking numbers from ${esc(file.name)}</h2>
      ${r.matches.length ? `<div class="wrap-x"><table class="list"><thead><tr><th></th><th>Order</th><th>Customer</th><th>Status</th><th>Tracking</th><th>Carrier</th></tr></thead><tbody>
        ${r.matches.map((m, i) => `<tr><td><input type="checkbox" data-m="${i}" ${m.already ? 'disabled' : 'checked'}></td><td><strong>${esc(m.number)}</strong></td><td>${esc(m.name)}</td><td>${esc(m.status)}</td>
          <td><code>${esc(m.tracking)}</code>${m.already ? ' <span class="muted">(already on the order)</span>' : m.replaces ? ` <span class="badge pay warn">replaces ${esc(m.replaces)}</span>` : ''}</td>
          <td><select data-carrier="${i}">${[...new Set([m.carrier, ...carriers.map((c) => c.name)])].filter(Boolean).map((c) => `<option ${c === m.carrier ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></td></tr>`).join('')}
      </tbody></table></div>` : '<p class="muted">No rows matched an order.</p>'}
      ${r.unmatched.length ? `<details style="margin-top:10px"><summary>${r.unmatched.length} row${r.unmatched.length === 1 ? '' : 's'} didn't match an order</summary>${r.unmatched.map((u) => `<div class="muted" style="font-size:.9rem">${esc(u.tracking)} · ${esc(u.name)} ${esc(u.zip)} · ${esc(u.reason)}</div>`).join('')}</details>` : ''}
      ${todo.length ? `<div style="display:flex;gap:14px;flex-wrap:wrap;align-items:center;margin-top:14px">
        ${r.shippedStatus ? `<label class="check" style="margin:0"><input type="checkbox" id="ti-ship" checked> Mark them "${esc(r.shippedStatus)}"</label>` : ''}
        <label class="check" style="margin:0"><input type="checkbox" id="ti-email" ${emailsOn ? 'checked' : 'disabled'}> Email customers their tracking link${emailsOn ? '' : ' (email is off)'}</label>
        <button class="btn" id="ti-go">Save tracking numbers</button><button class="btn secondary" id="ti-cancel">Cancel</button></div><div id="ti-msg"></div>` : '<button class="btn secondary" id="ti-cancel" style="margin-top:12px">Close</button>'}
    </div>`;
    $('#ti-cancel').addEventListener('click', () => { box.innerHTML = ''; });
    $('#ti-go')?.addEventListener('click', async () => {
      const chosen = r.matches.map((m, i) => ({ ...m, carrier: box.querySelector(`[data-carrier="${i}"]`).value, on: box.querySelector(`[data-m="${i}"]`).checked })).filter((m) => m.on);
      $('#ti-go').disabled = true;
      const failed = [];
      for (const m of chosen) {
        const o = orders.find((x) => x.id === m.orderId);
        const body = { tracking: { carrier: m.carrier, number: m.tracking }, notifyCustomer: $('#ti-email').checked };
        // Orders already further along (e.g. Completed) keep their status.
        if ($('#ti-ship')?.checked && o && !['Shipped', 'Completed', full.settings.orders.cancelledStatus].includes(o.status)) body.status = r.shippedStatus;
        try { Object.assign(o, await call(`/api/admin/orders/${encodeURIComponent(m.orderId)}`, { method: 'PUT', body })); } catch (err) { failed.push(`${m.number}: ${err.message}`); }
      }
      rows();
      flash(box, failed.length ? `Saved ${chosen.length - failed.length}. Failed:\n${failed.join('\n')}` : `Saved ${chosen.length} tracking number${chosen.length === 1 ? '' : 's'}.`, failed.length ? 'error' : 'ok');
    });
  });
  $('#o-pirate').addEventListener('click', () => pirateShip(''));
  $('#o-search').addEventListener('input', rows);
  $('#o-status').addEventListener('input', rows);
  rows();

  $('#o-rows').addEventListener('click', (e) => {
    const pick = e.target.closest('td.pick');
    if (pick) {
      const box = pick.querySelector('input');
      if (e.target !== box) box.checked = !box.checked;
      if (box.checked) picked.add(box.dataset.pick); else picked.delete(box.dataset.pick);
      box.closest('tr').classList.toggle('picked', box.checked);
      $('#o-all').checked = shown.every((o) => picked.has(o.id));
      bulkBar();
      return;
    }
    const tr = e.target.closest('tr[data-id]');
    if (tr) showOrder(orders.find((o) => o.id === tr.dataset.id));
  });

  function showOrder(o) {
    const d = $('#o-detail');
    const c = o.customer;
    const t = o.totals;
    d.innerHTML = `
      <div class="drawer-backdrop" id="od-backdrop">
        <div class="drawer-panel" role="dialog" aria-label="Order ${esc(o.number)}">
          <div class="drawer-head">
            <h1>Order ${esc(o.number)}</h1>
            <a class="btn secondary small" href="${esc(o.orderUrl)}" target="_blank" rel="noopener" title="The page your customer sees (the link from their email)">Customer page ↗</a>
            <a class="btn secondary small" href="/api/admin/orders/${encodeURIComponent(o.id)}/document?type=slip" target="_blank" rel="noopener">Packing slip</a>
            <a class="btn secondary small" href="/api/admin/orders/${encodeURIComponent(o.id)}/document?type=invoice" target="_blank" rel="noopener">Invoice</a>
            ${o.items.some((i) => i.type !== 'giftcard') && c.address && t.shippingId !== 'pickup' ? `<button class="btn secondary small" id="od-pirate" title="${o.labelExportedAt ? `Exported ${esc(fmtDate(o.labelExportedAt))}` : 'Download this order for Pirate Ship'}">Pirate Ship${o.labelExportedAt ? ' ✓' : ''}</button>` : ''}
            <button class="btn danger small" id="od-delete">Delete</button>
            <button class="drawer-close" id="od-close" type="button" aria-label="Close order details">×</button>
          </div>
          <div class="order-actions">
            <div class="field" style="margin:0"><label for="od-status">Status</label>
              <select id="od-status">${statuses.map((s) => `<option ${s === o.status ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
              <label class="check" style="margin-top:8px;font-size:.84rem" title="${emailsOn ? 'Sends an email when the new status is one of the statuses picked under Settings > Email notifications.' : 'Turn on emails under Settings > Email notifications.'}"><input type="checkbox" id="od-notify" ${emailsOn ? 'checked' : 'disabled'}> Email customer</label>
            </div>
            <div class="field" style="margin:0"><label for="od-carrier">Shipping carrier</label>
              <select id="od-carrier"><option value="">None</option>${carriers.map((c) => `<option ${c.name === o.tracking.carrier ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
            <div class="field" style="margin:0"><label for="od-tracking">Tracking number</label>
              <input id="od-tracking" class="mono" value="${esc(o.tracking.number)}" autocomplete="off">
              ${o.tracking.url ? `<a href="${esc(o.tracking.url)}" target="_blank" rel="noopener" style="font-size:.82rem;display:inline-block;margin-top:4px">Track ↗</a>` : ''}</div>
          </div>
          <div class="pay-box">
            <h2>Payment ${payBadge(o)}</h2>
            <div class="kv" style="margin-top:8px">
              <div>Method</div><div>${o.payment.method === 'card' ? 'Card (Stripe)' : o.payment.method === 'giftcard' ? 'Gift card' : o.payment.method === 'none' ? 'Nothing to pay' : 'Pay later (invoice, cash…)'}</div>
              ${o.payment.amount ? `<div>Paid</div><div class="mono">${fmtMoney(o.payment.amount)}${o.payment.paidAt ? ` on ${fmtDate(o.payment.paidAt)}` : ''}</div>` : ''}
              ${o.payment.refunded ? `<div>Refunded</div><div class="mono">${fmtMoney(o.payment.refunded)}</div>` : ''}
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:end;margin-top:10px">
              ${o.stripeUrl ? `<a class="btn secondary small" href="${esc(o.stripeUrl)}" target="_blank" rel="noopener">View in Stripe ↗</a>` : ''}
              ${o.payment.method === 'card' && o.payment.status === 'paid' ? `<div class="field" style="margin:0"><label for="od-refund-amt">Refund amount</label><input id="od-refund-amt" type="number" step="0.01" min="0.01" placeholder="${(o.payment.amount - (o.payment.refunded || 0)).toFixed(2)} (all)" style="width:150px"></div><button class="btn secondary small" id="od-refund">Refund</button>` : ''}
              ${o.payment.method === 'invoice' && o.payment.status === 'due' ? '<button class="btn secondary small" id="od-mark-paid">Mark as paid</button>' : ''}
              ${o.payment.method === 'invoice' && o.payment.status === 'paid' ? '<button class="btn secondary small" id="od-mark-due">Mark as not paid</button>' : ''}
            </div>
            <div id="od-pay-msg"></div>
          </div>
          <div class="panel">
            <div class="row" style="align-items:start">
              <div>
                <h2>Customer</h2>
                <div class="kv">
                  <div>Name</div><div>${esc(c.name)}</div>
                  <div>Email</div><div><a href="mailto:${esc(c.email)}?subject=${encodeURIComponent(`Order ${o.number}`)}">${esc(c.email)}</a></div>
                  ${c.phone ? `<div>Phone</div><div>${esc(c.phone)}</div>` : ''}
                  <div>Account</div><div>${o.customerId ? 'Registered account' : '<span class="muted">Guest</span>'}</div>
                  ${o.shipBy ? `<div>Ships by</div><div>${new Date(`${o.shipBy}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</div>` : ''}
                  ${c.address ? `<div>Address</div><div style="white-space:pre-line">${esc(c.address)}</div>` : ''}
                  <div>Delivery</div><div>${esc(t.shippingName)}</div>
                  <div>Placed</div><div>${fmtDate(o.createdAt)}</div>
                </div>
                ${o.notes ? `<h2 style="margin-top:16px">Customer notes</h2><p style="white-space:pre-line;font-size:.9rem">${esc(o.notes)}</p>` : ''}
              </div>
              <div>
                <h2>Totals</h2>
                <div class="kv">
                  <div>Subtotal</div><div class="mono">${fmtMoney(t.subtotal)}</div>
                  ${t.discount ? `<div>Discount (${esc(t.discountCode)})</div><div class="mono">−${fmtMoney(t.discount)}</div>` : ''}
                  ${t.giftCard ? `<div>Gift card (${esc(t.giftCardCode)})</div><div class="mono">−${fmtMoney(t.giftCard)}</div>` : ''}
                  ${t.minimumAdjustment ? `<div>Minimum order adj.</div><div class="mono">${fmtMoney(t.minimumAdjustment)}</div>` : ''}
                  <div>Shipping</div><div class="mono">${fmtMoney(t.shipping)}</div>
                  ${t.tax ? `<div>Tax</div><div class="mono">${fmtMoney(t.tax)}</div>` : ''}
                  <div><strong>Total</strong></div><div class="mono"><strong>${fmtMoney(t.total)}</strong></div>
                </div>
                <h2 style="margin-top:16px">History</h2>
                ${o.history.map((h) => `<div class="muted" style="font-size:.82rem;margin-bottom:3px"><span class="mono">${fmtDate(h.at)}</span>: ${esc(h.status)}${h.note ? ` · ${esc(h.note)}` : ''}${h.emailed ? ' · emailed' : ''}</div>`).join('')}
              </div>
            </div>
          </div>
          <h2 style="margin:18px 0 10px;font-size:1.05rem">Items &amp; print files</h2>
          <div class="wrap-x"><table class="list"><thead><tr><th>Item</th><th>Details</th><th>Qty</th><th>Total</th><th>Files</th></tr></thead><tbody>
            ${o.items.map((i, n) => i.type === 'giftcard' ? `
              <tr><td><strong>${esc(i.recipientName ? `Gift card for ${i.recipientName}` : 'Gift card')}</strong><div class="muted" style="font-size:.82rem">${fmtMoney(i.amount)} each</div></td>
                <td style="font-size:.85rem">${esc(i.recipientEmail || o.customer.email)}${i.message ? `<div class="muted">“${esc(i.message)}”</div>` : ''}</td>
                <td class="mono">${i.quantity}</td><td class="mono">${fmtMoney(i.lineTotal)}</td>
                <td>${i.codes?.length ? i.codes.map((c) => `<code>${esc(c)}</code>`).join('<br>') : '<span class="muted" style="font-size:.82rem">Made when paid</span>'}</td></tr>` : i.type === 'keychain' ? `
              <tr><td><strong>Keychain: "${esc(i.text)}"</strong>${i.printed ? ' <span class="badge pay ok">Printed</span>' : ''}${i.stlFile ? ' <span class="badge pay ok">STL ready</span>' : ''}<div class="muted" style="font-size:.82rem">Custom keychain</div></td>
                <td style="font-size:.84rem">${esc([i.sizeName, i.fontName, i.shapeName, `${i.baseColor} base`, `${i.textColor} letters`].filter(Boolean).join(' · '))}${i.dims?.maxLengthMm ? `<div class="muted mono">Fits ${esc(String(i.dims.maxLengthMm))} × ${esc(String(i.dims.maxHeightMm))} mm${i.letterHeightMm ? `, letters ${esc(String(i.letterHeightMm))} mm` : ''}</div>`
                    : i.dims ? `<div class="muted mono">${esc(String(i.dims.letterHeightMm))} mm letters</div>` : ''}
                  <div class="muted mono">${fmtMoney(i.unitPrice)} each</div></td>
                <td class="mono">${i.quantity}</td><td class="mono">${fmtMoney(i.lineTotal)}</td>
                <td><div class="kc-dl-row">
                  <a class="btn small" href="/api/admin/orders/${encodeURIComponent(o.id)}/keychain/${n}?format=stl" title="Combined printable STL file">Download STL</a>
                  <a class="btn secondary small" href="/api/admin/orders/${encodeURIComponent(o.id)}/keychain/${n}?format=3mf" title="Base and letters as two parts for multi-color slicers">3MF</a>
                  <a class="btn secondary small" href="/api/admin/orders/${encodeURIComponent(o.id)}/keychain/${n}?format=base">Base STL</a>
                  <a class="btn secondary small" href="/api/admin/orders/${encodeURIComponent(o.id)}/keychain/${n}?format=letters">Letters STL</a>
                </div></td></tr>` : i.type === 'custom' ? `
              <tr><td><strong class="mono">${esc(i.fileName)}</strong><div class="muted" style="font-size:.82rem">Custom print</div></td>
                <td style="font-size:.84rem">${esc([i.options.materialName, i.options.color, i.options.infillLabel, i.options.layerLabel, i.options.finishName, i.options.supports && 'supports', i.options.rush && 'RUSH'].filter(Boolean).join(' · '))}
                  <div class="muted mono">~${i.estimate.grams} g · ~${i.estimate.hours} h each · ${fmtMoney(i.breakdown.unitPrice)} each</div></td>
                <td class="mono">${i.quantity}</td><td class="mono">${fmtMoney(i.lineTotal)}</td>
                <td>${i.fileDeleted ? '<span class="muted" style="font-size:.82rem" title="Deleted automatically, as set in Settings › Quoting">File deleted</span>' : `<a class="btn secondary small" href="/api/admin/uploads/${encodeURIComponent(i.uploadId)}/download">Download</a>`}</td></tr>` : `
              <tr><td><strong>${esc(i.name)}</strong><div class="muted" style="font-size:.82rem">Store item</div></td>
                <td>${esc(i.color)}</td><td class="mono">${i.quantity}</td><td class="mono">${fmtMoney(i.lineTotal)}</td><td></td></tr>`).join('')}
          </tbody></table></div>
          <div class="field" style="margin-top:18px"><label for="od-notes">Private notes (only you see these)</label><textarea id="od-notes" rows="3">${esc(o.adminNotes)}</textarea></div>
          <button class="btn" id="od-save">Save order</button> <span id="od-msg" style="margin-left:8px;font-size:.88rem"></span>
        </div>
      </div>`;

    const closeDrawer = () => {
      d.innerHTML = '';
      document.removeEventListener('keydown', onEsc);
    };
    const onEsc = (e) => { if (e.key === 'Escape') closeDrawer(); };
    document.addEventListener('keydown', onEsc);
    $('#od-close').addEventListener('click', closeDrawer);
    $('#od-backdrop').addEventListener('click', (e) => { if (e.target.id === 'od-backdrop') closeDrawer(); });

    $('#od-save').addEventListener('click', async () => {
      try {
        const updated = await call(`/api/admin/orders/${o.id}`, {
          method: 'PUT',
          body: { status: $('#od-status').value, adminNotes: $('#od-notes').value, notifyCustomer: $('#od-notify').checked, tracking: { carrier: $('#od-carrier').value, number: $('#od-tracking').value } },
        });
        Object.assign(o, updated);
        rows();
        showOrder(o);
        $('#od-msg').textContent = updated.emailed ? 'Saved. The customer is being emailed.' : 'Saved.';
      } catch (e) { $('#od-msg').textContent = e.message; }
    });
    const payUpdate = async (body, msg) => {
      try {
        Object.assign(o, await call(`/api/admin/orders/${o.id}`, { method: 'PUT', body }));
        rows();
        showOrder(o);
        flash($('#od-pay-msg'), msg);
      } catch (e) { flash($('#od-pay-msg'), e.message, 'error'); }
    };
    $('#od-mark-paid')?.addEventListener('click', () => payUpdate({ paymentStatus: 'paid' }, 'Marked as paid.'));
    $('#od-mark-due')?.addEventListener('click', () => payUpdate({ paymentStatus: 'due' }, 'Marked as not paid.'));
    $('#od-refund')?.addEventListener('click', async () => {
      const raw = $('#od-refund-amt').value;
      const left = o.payment.amount - (o.payment.refunded || 0);
      const amount = raw === '' ? left : Number(raw);
      if (!confirm(`Refund ${fmtMoney(amount)} to the customer's card? This cannot be undone.`)) return;
      try {
        Object.assign(o, await call(`/api/admin/orders/${o.id}/refund`, { method: 'POST', body: raw === '' ? {} : { amount } }));
        rows();
        showOrder(o);
        flash($('#od-pay-msg'), `Refunded ${fmtMoney(amount)}. It shows on the customer's statement in 5 to 10 days.`);
      } catch (e) { flash($('#od-pay-msg'), e.message, 'error'); }
    });
    $('#od-pirate')?.addEventListener('click', async () => {
      if (await pirateShip(o.id)) {
        o.labelExportedAt = new Date().toISOString();
        $('#od-pirate').textContent = 'Pirate Ship ✓';
      }
    });
    $('#od-delete').addEventListener('click', async () => {
      if (!confirm(`Delete order ${o.number}? This cannot be undone.`)) return;
      await call(`/api/admin/orders/${o.id}`, { method: 'DELETE' });
      orders.splice(orders.indexOf(o), 1);
      closeDrawer();
      rows();
    });
  }
}

// ======================= dashboard =======================

function revenueChart(byDay) {
  const W = 720, H = 200, padL = 52, padB = 22, padT = 10;
  const max = Math.max(1, ...byDay.map((d) => d.revenue));
  const nice = (() => { const m = 10 ** Math.floor(Math.log10(max)); return Math.ceil(max / m) * m; })();
  const slot = (W - padL) / byDay.length;
  const bw = Math.max(2, slot - 2);
  const y = (v) => H - padB - (v / nice) * (H - padB - padT);
  const grid = [0, 0.5, 1].map((f) => `<line x1="${padL}" x2="${W}" y1="${y(nice * f)}" y2="${y(nice * f)}"/><text x="${padL - 6}" y="${y(nice * f) + 4}" text-anchor="end">${esc(fmtMoney(nice * f).replace(/\.00$/, ''))}</text>`).join('');
  const every = Math.ceil(byDay.length / 8);
  const bars = byDay.map((d, i) => {
    const x = padL + i * slot + 1;
    const h = Math.max(0, H - padB - y(d.revenue));
    const r = Math.min(4, bw / 2, h);
    const label = `${new Date(`${d.date}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}: ${fmtMoney(d.revenue)} from ${d.orders} order${d.orders === 1 ? '' : 's'}`;
    // A tall transparent hit area makes small bars easy to hover.
    return `<g><title>${esc(label)}</title><rect x="${x}" y="${padT}" width="${bw}" height="${H - padB - padT}" fill="transparent"/>
      ${h > 0 ? `<path class="barp" d="M${x},${H - padB} v${-(h - r)} q0,${-r} ${r},${-r} h${bw - 2 * r} q${r},0 ${r},${r} v${h - r} z"/>` : ''}
      ${i % every === 0 ? `<text x="${x + bw / 2}" y="${H - 6}" text-anchor="middle">${esc(new Date(`${d.date}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))}</text>` : ''}</g>`;
  }).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Sales per day">${grid}${bars}</svg>`;
}

async function renderDashboard() {
  const v = $('#view');
  let days = Number(sessionStorage.getItem('dash_days')) || 30;
  async function draw() {
    const [st, backupList, full, copies] = await Promise.all([call(`/api/admin/stats?days=${days}`), call('/api/admin/backups'), call('/api/admin/settings'), call('/api/admin/backup-copies')]);
    const fs = full.settings;
    const maxItem = Math.max(1, ...st.topItems.map((i) => i.revenue));
    const card = (k, val, extra = '') => `<div class="stat-card"><div class="k">${esc(k)}</div><div class="v">${val}${extra}</div></div>`;
    v.innerHTML = `
      <div class="head"><h1>Dashboard</h1>
        <select id="d-days" style="max-width:180px">${[7, 30, 90, 365].map((n) => `<option value="${n}" ${n === days ? 'selected' : ''}>Last ${n === 365 ? 'year' : `${n} days`}</option>`).join('')}</select>
        <a class="btn secondary small" href="/api/admin/orders.csv">Export orders (CSV)</a>
      </div>
      ${!fs.payments.stripeEnabled ? '<div class="notice info">Card payments are off. Turn them on under Settings &gt; Payments (Stripe).</div>' : ''}
      <div class="stat-cards">
        ${card('Sales', esc(fmtMoney(st.revenue)))}
        ${card('Orders', st.orders)}
        ${card('Average order', esc(fmtMoney(st.averageOrder)))}
        ${card('To do', st.toDo, ' <small>open orders</small>')}
        ${card('Waiting for payment', st.awaitingPayment)}
      </div>
      <section class="panel"><h2 style="margin-top:0">Sales per day</h2>${revenueChart(st.byDay)}
        <p class="help" style="margin:4px 0 0">Paid orders and pay-later orders, minus refunds in the totals above. Cancelled and unpaid card orders don't count. Hover a bar for that day.</p></section>
      <div class="dash-grid" style="margin-top:18px">
        <section class="panel"><h2 style="margin-top:0">Best sellers</h2>
          ${st.topItems.length ? st.topItems.map((i) => `<div class="hbar"><strong>${esc(i.name)}</strong><span>${esc(fmtMoney(i.revenue))} · ${i.quantity} sold</span><div class="track"><span style="width:${(i.revenue / maxItem) * 100}%"></span></div></div>`).join('') : '<p class="muted">No sales in this period yet.</p>'}
          ${st.discountUses.length ? `<h3>Discount codes used</h3><div class="kv">${st.discountUses.map((d) => `<div>${esc(d.code)}</div><div>${d.uses}×</div>`).join('')}</div>` : ''}
        </section>
        <section class="panel"><h2 style="margin-top:0">Orders by status</h2>
          <div class="kv">${fs.orders.statuses.filter((x) => st.statusCounts[x]).map((x) => `<div>${esc(x)}</div><div>${st.statusCounts[x]}</div>`).join('') || '<div class="muted">No orders yet.</div>'}</div>
          <h2 style="margin-top:22px">Backups</h2>
          <p class="help">${fs.backups.automaticBackups ? `A copy of all orders, products and settings is saved every day and kept for ${fs.backups.keepDays} days.` : 'Daily backups are off (Settings &gt; Backups).'} They are saved in the data/backups folder on this computer.</p>
          ${copies.targets.length ? `<div style="margin:8px 0 12px;font-size:.92rem">${copies.last ? copies.last.results.map((r) => `<div>${r.ok ? `✅ Copied to <strong>${esc(r.folder)}</strong>, ${esc(fmtDate(copies.last.at))}` : `⚠️ Couldn't copy to <strong>${esc(r.folder)}</strong>: <span style="color:#c93a3a">${esc(r.error)}</span>`}</div>`).join('') : `<div class="muted">Copies go to ${copies.targets.map(esc).join(' and ')} with the next backup.</div>`}</div>`
            : '<p class="notice error" style="font-size:.9rem">⚠️ Backups only exist on this Mac. Turn on "Copy to iCloud Drive" or set an extra folder in Settings › Backups.</p>'}
          <button class="btn secondary small" id="d-backup">Back up now</button> <span id="d-backup-msg" class="muted"></span>
          <div style="margin-top:10px;max-height:220px;overflow:auto">${backupList.length ? backupList.map((b) => `<div class="kv" style="grid-template-columns:1fr auto auto;font-size:.9rem;margin-bottom:4px"><div>${esc(fmtDate(b.createdAt))}</div><div>${fmtSize(b.size)}</div><div><a href="/api/admin/backups/${encodeURIComponent(b.name)}">Download</a></div></div>`).join('') : '<p class="muted">No backups yet.</p>'}</div>
        </section>
      </div>`;
    $('#d-days').addEventListener('change', (e) => { days = Number(e.target.value); sessionStorage.setItem('dash_days', days); draw(); });
    $('#d-backup').addEventListener('click', async () => {
      try { await call('/api/admin/backups', { method: 'POST' }); draw(); } catch (e) { $('#d-backup-msg').textContent = e.message; }
    });
  }
  await draw();
}

// ======================= print queue =======================

async function renderQueue() {
  const v = $('#view');
  let hideDone = sessionStorage.getItem('q_hide') !== '0';
  async function draw() {
    const rows = await call('/api/admin/queue');
    const left = rows.filter((r) => !r.printed);
    const shown = hideDone ? left : rows;
    // Filament needed, by material and color, for what is left.
    const need = new Map();
    for (const r of left) {
      const k = `${r.material || 'Unknown'}|${r.color || ''}`;
      need.set(k, (need.get(k) || 0) + r.grams);
    }
    const hours = left.reduce((a, r) => a + (r.hours || 0), 0);
    v.innerHTML = `
      <div class="head"><h1>Print queue</h1>
        <label class="check" style="margin:0;font-size:.95rem"><input type="checkbox" id="q-hide" ${hideDone ? 'checked' : ''}> Hide printed items</label></div>
      <p class="help" style="margin-top:-6px">Items from orders that are ${esc((publicSettings?.orders?.printQueueStatuses || ['New', 'Reviewing', 'Printing']).join(', '))}, oldest first. Tick an item when it's printed. Change which statuses show under Settings &gt; Orders.</p>
      <div class="stat-cards">
        <div class="stat-card"><div class="k">Items to print</div><div class="v">${left.reduce((a, r) => a + r.quantity, 0)}</div></div>
        <div class="stat-card"><div class="k">Estimated print time</div><div class="v">${hours ? `${hours.toFixed(1)} <small>h (custom prints)</small>` : '—'}</div></div>
        <div class="stat-card"><div class="k">Filament needed</div><div class="v">${(left.reduce((a, r) => a + r.grams, 0) / 1000).toFixed(2)} <small>kg</small></div></div>
      </div>
      ${need.size ? `<div class="panel"><h2 style="margin-top:0">Filament by material and color</h2><div class="kv">${[...need].sort((a, b) => b[1] - a[1]).map(([k, g]) => { const [m, c] = k.split('|'); return `<div>${esc(m)}${c ? ` · ${esc(c)}` : ''}</div><div>${g ? `${g} g` : '<span class="muted">weight not set</span>'}</div>`; }).join('')}</div></div>` : ''}
      <div class="wrap-x"><table class="list"><thead><tr><th>Printed</th><th>Order</th><th>Item</th><th>Material</th><th>Qty</th><th>Est.</th><th>Due</th><th></th></tr></thead><tbody>
        ${shown.length ? shown.map((r) => `<tr class="${r.printed ? 'muted' : ''}">
          <td><input type="checkbox" data-o="${esc(r.orderId)}" data-n="${r.n}" ${r.printed ? 'checked' : ''} aria-label="Printed"></td>
          <td><strong>${esc(r.number)}</strong><div class="muted" style="font-size:.85rem">${esc(r.customer)} · ${esc(r.status)}</div></td>
          <td>${esc(r.title)}${r.rush ? ' <span class="badge hot">RUSH</span>' : ''}<div class="muted" style="font-size:.85rem">${esc(r.detail)}</div></td>
          <td>${esc(r.material)}<div class="muted" style="font-size:.85rem">${esc(r.color)}</div></td>
          <td>${r.quantity}</td>
          <td style="white-space:nowrap">${r.grams ? `${r.grams} g` : ''}${r.hours ? `<div class="muted" style="font-size:.85rem">${r.hours} h</div>` : ''}</td>
          <td style="white-space:nowrap">${r.dueBy ? new Date(r.dueBy).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : ''}</td>
          <td style="white-space:nowrap">${r.file ? `<a class="btn ${r.type === 'keychain' ? '' : 'secondary '}small" href="${esc(r.file)}">${r.type === 'keychain' ? 'STL' : 'File'}</a>` : ''}${r.file3mf ? ` <a class="btn secondary small" href="${esc(r.file3mf)}">3MF</a>` : ''}</td></tr>`).join('') : `<tr><td colspan="8" class="muted">${rows.length ? 'Everything is printed.' : 'Nothing to print right now.'}</td></tr>`}
      </tbody></table></div>`;
    $('#q-hide').addEventListener('change', (e) => { hideDone = e.target.checked; sessionStorage.setItem('q_hide', hideDone ? '1' : '0'); draw(); });
    v.querySelectorAll('input[data-o]').forEach((cb) => cb.addEventListener('change', async () => {
      try {
        await call(`/api/admin/orders/${encodeURIComponent(cb.dataset.o)}/items/${cb.dataset.n}`, { method: 'PUT', body: { printed: cb.checked } });
        draw();
      } catch (err) { alert(err.message); }
    }));
  }
  await draw();
}

// ======================= inbox =======================

async function renderInbox() {
  const v = $('#view');
  let show = sessionStorage.getItem('inbox_show') || 'open';
  async function draw() {
    const { requests, reviews } = await call('/api/admin/inbox');
    const reqs = requests.filter((r) => show === 'all' || r.status === 'open');
    const pending = reviews.filter((r) => !r.approved);
    const revs = show === 'all' ? reviews : pending;
    const stars = (n) => `<span style="color:#e0a020">${'★'.repeat(n)}${'☆'.repeat(5 - n)}</span>`;
    v.innerHTML = `
      <div class="head"><h1>Inbox</h1>
        <select id="ib-show" style="max-width:220px"><option value="open" ${show === 'open' ? 'selected' : ''}>Needs attention</option><option value="all" ${show === 'all' ? 'selected' : ''}>Everything</option></select></div>
      <section class="panel"><h2 style="margin-top:0">Quote requests</h2>
        ${reqs.length ? reqs.map((r) => `<div class="inbox-item" data-req="${esc(r.id)}">
          <div class="inbox-head"><strong>${esc(r.name)}</strong> <a href="mailto:${esc(r.email)}?subject=${encodeURIComponent('Your quote request')}">${esc(r.email)}</a>
            <span class="muted" style="font-size:.85rem">${fmtDate(r.createdAt)}</span> <span class="status-pill">${esc(r.status)}</span></div>
          <p style="white-space:pre-line;margin:8px 0">${esc(r.message)}</p>
          ${r.upload ? `<div class="muted" style="font-size:.9rem">📎 ${esc(r.upload.fileName)}${r.upload.sizeMm ? ` · ${r.upload.sizeMm.map((n) => Math.round(n)).join(' × ')} mm` : ''}${r.quote ? ` · instant price ${fmtMoney(r.quote.lineTotal)} (${esc(r.quote.options.materialName)}, ${esc(r.quote.options.color)}, ×${r.quote.options.quantity})${r.quote.fits ? '' : ' · too big for the printer'}` : ''}
            ${r.fileUrl ? ` <a href="${esc(r.fileUrl)}">Download</a>` : ' (file deleted)'}</div>` : ''}
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
            <a class="btn small" href="mailto:${esc(r.email)}?subject=${encodeURIComponent('Your quote request')}&body=${encodeURIComponent(`Hi ${r.name.split(' ')[0]},\n\nThanks for your request:\n> ${r.message.replace(/\n/g, '\n> ')}\n\n`)}">Reply by email</a>
            ${r.status !== 'replied' ? '<button class="btn secondary small" data-set="replied">Mark replied</button>' : ''}
            ${r.status !== 'closed' ? '<button class="btn secondary small" data-set="closed">Close</button>' : '<button class="btn secondary small" data-set="open">Reopen</button>'}
            <button class="btn danger small" data-delreq>Delete</button>
          </div></div>`).join('') : '<p class="muted">No open requests.</p>'}
      </section>
      <section class="panel"><h2 style="margin-top:0">Product reviews ${pending.length ? `<span class="badge pay warn">${pending.length} to check</span>` : ''}</h2>
        <p class="help">Only customers with an order can leave a review. A review shows on the product page once you approve it.</p>
        ${revs.length ? revs.map((r) => `<div class="inbox-item" data-rev="${esc(r.id)}">
          <div class="inbox-head">${stars(r.rating)} <strong>${esc(r.productName)}</strong> <span class="muted" style="font-size:.85rem">${esc(r.name)} · order ${esc(r.orderNumber)} · ${fmtDate(r.createdAt)}</span>
            ${r.approved ? '<span class="badge pay ok">Shown</span>' : '<span class="badge pay warn">Waiting</span>'}</div>
          ${r.text ? `<p style="white-space:pre-line;margin:8px 0">${esc(r.text)}</p>` : '<p class="muted">(No text, just stars.)</p>'}
          ${r.photo ? `<div class="review-photo-admin"><a href="${esc(r.photo)}" target="_blank" rel="noopener"><img src="${esc(sized(r.photo, 320))}" alt="Customer's photo"></a>
            <button class="btn secondary small" data-delphoto>Remove photo</button></div>` : ''}
          <div class="field" style="margin:6px 0"><label>Public reply (optional)</label><textarea rows="2" data-reply>${esc(r.reply || '')}</textarea></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            ${r.approved ? '<button class="btn secondary small" data-approve="0">Hide</button>' : '<button class="btn small" data-approve="1">Approve and show</button>'}
            <button class="btn secondary small" data-savereply>Save reply</button>
            <button class="btn danger small" data-delrev>Delete</button>
          </div></div>`).join('') : '<p class="muted">No reviews to check.</p>'}
      </section>`;
    $('#ib-show').addEventListener('change', (e) => { show = e.target.value; sessionStorage.setItem('inbox_show', show); draw(); });
  }
  v.addEventListener('click', async (e) => {
    const t = e.target;
    const reqEl = t.closest('[data-req]');
    const revEl = t.closest('[data-rev]');
    try {
      if (reqEl && t.dataset.set) await call(`/api/admin/requests/${reqEl.dataset.req}`, { method: 'PUT', body: { status: t.dataset.set } });
      else if (reqEl && t.hasAttribute('data-delreq')) { if (!confirm('Delete this request?')) return; await call(`/api/admin/requests/${reqEl.dataset.req}`, { method: 'DELETE' }); }
      else if (revEl && t.dataset.approve) await call(`/api/admin/reviews/${revEl.dataset.rev}`, { method: 'PUT', body: { approved: t.dataset.approve === '1', reply: revEl.querySelector('[data-reply]').value } });
      else if (revEl && t.hasAttribute('data-savereply')) await call(`/api/admin/reviews/${revEl.dataset.rev}`, { method: 'PUT', body: { reply: revEl.querySelector('[data-reply]').value } });
      else if (revEl && t.hasAttribute('data-delphoto')) { if (!confirm('Remove this photo? The review stays.')) return; await call(`/api/admin/reviews/${revEl.dataset.rev}`, { method: 'PUT', body: { removePhoto: true } }); }
      else if (revEl && t.hasAttribute('data-delrev')) { if (!confirm('Delete this review?')) return; await call(`/api/admin/reviews/${revEl.dataset.rev}`, { method: 'DELETE' }); }
      else return;
      draw();
    } catch (err) { alert(err.message); }
  });
  await draw();
}

// ======================= customers =======================

async function renderCustomers() {
  const v = $('#view');
  const list = await call('/api/admin/customers');
  let q = '';
  v.innerHTML = `
    <div class="head"><h1>Customers</h1><input id="c-find" type="search" placeholder="Name or email" style="max-width:240px"></div>
    <p class="help">Customers who made an account (the email list is further down). Guests are not listed (their details are on their orders). Customers can delete their own account; turn accounts off in Settings › Customer accounts.</p>
    <div class="stat-cards" id="c-stats"></div>
    <div class="wrap-x"><table class="list"><thead><tr><th>Name</th><th>Email</th><th>Orders</th><th>Spent</th><th>Joined</th><th></th></tr></thead><tbody id="c-rows"></tbody></table></div>`;
  function draw() {
    const shown = list.filter((c) => !q || `${c.name} ${c.email}`.toLowerCase().includes(q));
    $('#c-stats').innerHTML = `<div class="stat-card"><div class="k">Accounts</div><div class="v">${list.length}</div></div><div class="stat-card"><div class="k">With an order</div><div class="v">${list.filter((c) => c.orders).length}</div></div>`;
    $('#c-rows').innerHTML = shown.length ? shown.map((c) => `<tr data-id="${esc(c.id)}">
        <td><strong>${esc(c.name)}</strong>${c.phone ? `<div class="muted" style="font-size:.85rem">${esc(c.phone)}</div>` : ''}</td>
        <td><a href="mailto:${esc(c.email)}">${esc(c.email)}</a>${c.verified ? '' : ' <span class="badge" title="Has not clicked the confirmation link yet">not confirmed</span>'}</td>
        <td>${c.orders}${c.lastOrder ? `<div class="muted" style="font-size:.85rem">last ${fmtDate(c.lastOrder)}</div>` : ''}</td>
        <td>${fmtMoney(c.spent)}</td>
        <td>${fmtDate(c.createdAt)}</td>
        <td><button class="btn danger small" data-del>Delete</button></td>
      </tr>`).join('') : '<tr><td colspan="6" class="muted">No customer accounts yet.</td></tr>';
  }
  $('#c-find').addEventListener('input', (e) => { q = e.target.value.toLowerCase(); draw(); });

  // Email sign-ups and cart reminders.
  const mail = await call('/api/admin/subscribers');
  const r = mail.reminders;
  v.insertAdjacentHTML('beforeend', `
    <div class="head" style="margin-top:34px"><h2 style="margin:0">Email list</h2>
      <a class="btn secondary" href="/api/admin/subscribers.csv" download>⬇️ Download list (CSV)</a></div>
    <p class="help">People who signed up for news and deals, at the bottom of the site or in the cart. To send them an email, import the CSV into a newsletter service (for example Mailchimp, MailerLite or Buttondown, which handle unsubscribes for you). ${mail.unsubscribed} address${mail.unsubscribed === 1 ? ' has' : 'es have'} unsubscribed from all marketing emails.</p>
    <div class="stat-cards">
      <div class="stat-card"><div class="k">Signed up</div><div class="v">${mail.subscribers.length}</div></div>
      <div class="stat-card"><div class="k">Cart reminders sent</div><div class="v">${r.sent}</div></div>
      <div class="stat-card"><div class="k">Came back to their cart</div><div class="v">${r.clicked}</div></div>
      <div class="stat-card"><div class="k">Ordered after a reminder</div><div class="v">${r.ordered}</div></div>
    </div>
    <div class="wrap-x"><table class="list"><thead><tr><th>Email</th><th>Name</th><th>Signed up</th><th>Where</th><th></th></tr></thead><tbody id="s-rows">
      ${mail.subscribers.length ? mail.subscribers.map((x) => `<tr data-email="${esc(x.email)}"><td>${esc(x.email)}</td><td>${esc(x.name || '')}</td><td>${fmtDate(x.createdAt)}</td><td>${x.source === 'checkout' ? 'Cart' : 'Footer'}</td><td><button class="btn secondary small" data-unsub>Remove</button></td></tr>`).join('')
        : '<tr><td colspan="5" class="muted">No sign-ups yet.</td></tr>'}
    </tbody></table></div>`);
  v.addEventListener('click', async (e) => {
    if (!e.target.hasAttribute('data-unsub')) return;
    const row = e.target.closest('tr');
    if (!confirm(`Remove ${row.dataset.email} from the email list?`)) return;
    try {
      await call(`/api/admin/subscribers/${encodeURIComponent(row.dataset.email)}`, { method: 'DELETE' });
      row.remove();
    } catch (err) { alert(err.message); }
  });
  v.addEventListener('click', async (e) => {
    if (!e.target.hasAttribute('data-del')) return;
    const id = e.target.closest('tr').dataset.id;
    const c = list.find((x) => x.id === id);
    if (!confirm(`Delete the account of ${c.name} (${c.email})? Their orders stay; they just won't be tied to an account.`)) return;
    try {
      await call(`/api/admin/customers/${encodeURIComponent(id)}`, { method: 'DELETE' });
      list.splice(list.indexOf(c), 1);
      draw();
    } catch (err) { alert(err.message); }
  });
  draw();
}

// ======================= gift cards =======================

async function renderGiftCards() {
  const v = $('#view');
  let find = '';
  async function draw() {
    const cards = await call('/api/admin/giftcards');
    const q = find.trim().toUpperCase();
    const list = [...cards].reverse().filter((c) => !q || c.code.includes(q) || `${c.recipientName} ${c.recipientEmail}`.toUpperCase().includes(q));
    const out = cards.filter((c) => !c.disabled).reduce((a, c) => a + c.balance, 0);
    v.innerHTML = `
      <div class="head"><h1>Gift cards</h1><button class="btn" id="gc-new">Make a gift card</button></div>
      <p class="help">Cards bought in the shop are made and emailed when the order is paid. You can also make one here, for a giveaway or to make up for a problem. Turn gift cards on or off under Settings › Gift cards.</p>
      <div class="stat-cards"><div class="stat-card"><div class="k">Cards</div><div class="v">${cards.length}</div></div><div class="stat-card"><div class="k">Unspent balance</div><div class="v">${fmtMoney(out)}</div></div></div>
      <div id="gc-done"></div>
      <form class="panel hidden" id="gc-form">
        <h2 style="margin-top:0">New gift card</h2>
        <div class="row">
          <div class="field"><label for="gf-amount">Amount</label><input id="gf-amount" type="number" min="1" step="0.01" required></div>
          <div class="field"><label for="gf-months">Expires after (months, 0 = never)</label><input id="gf-months" type="number" min="0" step="1" value="0"></div>
        </div>
        <div class="row">
          <div class="field"><label for="gf-name">Recipient's name</label><input id="gf-name" maxlength="100"></div>
          <div class="field"><label for="gf-email">Recipient's email</label><input id="gf-email" type="email" maxlength="200"></div>
        </div>
        <div class="field"><label for="gf-from">From</label><input id="gf-from" maxlength="100"></div>
        <div class="field"><label for="gf-msg">Message</label><textarea id="gf-msg" rows="2" maxlength="500"></textarea></div>
        <label class="check field"><input type="checkbox" id="gf-send" checked> Email it to the recipient now</label>
        <div id="gf-out"></div>
        <div style="display:flex;gap:8px"><button class="btn" type="submit">Make it</button><button class="btn secondary" type="button" id="gf-cancel">Cancel</button></div>
      </form>
      <div class="field" style="max-width:320px"><label for="gc-find">Find</label><input id="gc-find" value="${esc(find)}" placeholder="Code, name or email"></div>
      <div class="wrap-x"><table class="list"><thead><tr><th>Code</th><th>For</th><th>Balance</th><th>Made</th><th>Status</th><th></th></tr></thead><tbody>
        ${list.length ? list.map((c) => {
          const expired = c.expiresOn && c.expiresOn < new Date().toISOString().slice(0, 10);
          return `<tr data-code="${esc(c.code)}">
          <td><code>${esc(c.code)}</code>${c.uses.length ? `<details><summary class="muted" style="font-size:.85rem">${c.uses.length} use${c.uses.length === 1 ? '' : 's'}</summary>${c.uses.map((u) => `<div class="muted" style="font-size:.85rem">${fmtDate(u.at)} · ${u.orderNumber ? `order ${esc(u.orderNumber)} · ` : ''}${fmtMoney(u.amount)}${u.released ? ' (given back)' : ''}${u.note ? ` · ${esc(u.note)}` : ''}</div>`).join('')}</details>` : ''}</td>
          <td>${esc(c.recipientName || '')}${c.recipientEmail ? `<div class="muted" style="font-size:.85rem">${esc(c.recipientEmail)}</div>` : ''}</td>
          <td><strong>${fmtMoney(c.balance)}</strong><div class="muted" style="font-size:.85rem">of ${fmtMoney(c.initial)}</div></td>
          <td>${fmtDate(c.createdAt)}<div class="muted" style="font-size:.85rem">${c.source === 'order' ? 'Bought in shop' : 'Made by admin'}${c.expiresOn ? ` · expires ${esc(c.expiresOn)}` : ''}</div></td>
          <td>${c.disabled ? '<span class="badge pay bad">Turned off</span>' : expired ? '<span class="badge pay warn">Expired</span>' : c.balance > 0 ? '<span class="badge pay ok">Active</span>' : '<span class="badge">Used up</span>'}${c.sentAt ? `<div class="muted" style="font-size:.85rem">Emailed ${fmtDate(c.sentAt)}</div>` : ''}</td>
          <td style="white-space:nowrap">
            ${c.recipientEmail ? '<button class="btn secondary small" data-act="send">Email it</button>' : ''}
            <button class="btn secondary small" data-act="balance">Set balance</button>
            <button class="btn ${c.disabled ? 'secondary' : 'danger'} small" data-act="toggle">${c.disabled ? 'Turn on' : 'Turn off'}</button>
          </td></tr>`;
        }).join('') : '<tr><td colspan="6" class="muted">No gift cards yet.</td></tr>'}
      </tbody></table></div>`;
    $('#gc-find').addEventListener('change', (e) => { find = e.target.value; draw(); });
    $('#gc-new').addEventListener('click', () => { $('#gc-form').classList.remove('hidden'); $('#gf-amount').focus(); });
    $('#gf-cancel').addEventListener('click', () => $('#gc-form').classList.add('hidden'));
    $('#gc-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const card = await call('/api/admin/giftcards', { method: 'POST', body: {
          amount: $('#gf-amount').value, validMonths: $('#gf-months').value, recipientName: $('#gf-name').value,
          recipientEmail: $('#gf-email').value, fromName: $('#gf-from').value, message: $('#gf-msg').value, send: $('#gf-send').checked,
        } });
        await draw();
        flash($('#gc-done'), `Made gift card ${card.code}.`);
      } catch (err) { flash($('#gf-out'), err.message, 'error'); }
    });
  }
  v.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    const code = btn?.closest('[data-code]')?.dataset.code;
    if (!code) return;
    try {
      if (btn.dataset.act === 'send') { await call(`/api/admin/giftcards/${code}/send`, { method: 'POST' }); alert('Sent.'); }
      else if (btn.dataset.act === 'toggle') await call(`/api/admin/giftcards/${code}`, { method: 'PUT', body: { disabled: btn.textContent.trim() === 'Turn off' } });
      else if (btn.dataset.act === 'balance') {
        const b = prompt(`New balance for ${code}:`);
        if (b == null || b.trim() === '') return;
        await call(`/api/admin/giftcards/${code}`, { method: 'PUT', body: { balance: Number(b) } });
      }
      draw();
    } catch (err) { alert(err.message); }
  });
  await draw();
}

// ======================= products =======================

async function renderProducts() {
  const products = await call('/api/admin/products');
  const v = $('#view');
  v.innerHTML = `
    <div class="head"><h1>Products</h1><button class="btn" id="p-new">Add product</button></div>
    <div id="p-editor"></div>
    <div class="wrap-x"><table class="list"><thead><tr><th></th><th>Name</th><th>Category</th><th>Price</th><th>Stock</th><th>Status</th></tr></thead><tbody id="p-rows"></tbody></table></div>`;

  const rows = () => {
    const sorted = [...products].sort((a, b) => (a.sortOrder - b.sortOrder) || a.name.localeCompare(b.name));
    $('#p-rows').innerHTML = sorted.length ? sorted.map((p) => `
      <tr class="click" data-id="${p.id}">
        <td>${p.images[0] ? `<img src="${esc(sized(p.images[0], 160))}" alt="">` : ''}</td>
        <td><strong>${esc(p.name)}</strong>${p.featured ? ' <span class="badge hot">Featured</span>' : ''}${p.model ? ' <span class="badge">3D</span>' : ''}</td>
        <td>${esc(p.category)}</td>
        <td>${fmtMoney(p.price)}</td>
        <td>${p.stock == null ? '<span class="muted">Unlimited</span>' : p.stock}</td>
        <td>${p.active ? 'Visible' : '<span class="muted">Hidden</span>'}</td>
      </tr>`).join('') : '<tr><td colspan="6" class="muted">No products yet. Add your first print.</td></tr>';
  };
  rows();

  $('#p-new').addEventListener('click', () => edit(null));
  $('#p-rows').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (tr) edit(products.find((p) => p.id === tr.dataset.id));
  });

  function edit(p) {
    const isNew = !p;
    p = p ? structuredClone(p) : { name: '', description: '', category: '', price: 0, compareAtPrice: null, stock: null, colors: '', material: '', dimensions: '', images: [], featured: false, active: true, sortOrder: 0 };
    const box = $('#p-editor');
    const f = (id, label, value, type = 'text', extra = '') => `<div class="field"><label for="${id}">${label}</label><input id="${id}" type="${type}" value="${esc(value ?? '')}" ${extra}></div>`;
    box.innerHTML = `
      <form class="panel" id="p-form">
        <h2>${isNew ? 'New product' : `Edit ${esc(p.name)}`}</h2>
        <div class="row">
          ${f('pf-name', 'Name', p.name, 'text', 'required')}
          ${f('pf-category', 'Category', p.category)}
          ${f('pf-price', 'Price', p.price, 'number', 'step="0.01" min="0" required')}
          ${f('pf-compare', 'Compare-at price (shows as a sale)', p.compareAtPrice, 'number', 'step="0.01" min="0"')}
          ${f('pf-stock', 'Stock (blank = unlimited / made to order)', p.stock, 'number', 'step="1"')}
          ${f('pf-sort', 'Sort order (lower shows first)', p.sortOrder, 'number', 'step="1"')}
          ${f('pf-material', 'Material', p.material)}
          ${f('pf-dimensions', 'Size / dimensions', p.dimensions)}
          ${f('pf-weight', 'Weight in grams (for shipping)', p.weightGrams ?? 0, 'number', 'step="1" min="0"')}
        </div>
        ${f('pf-colors', 'Colors customers can pick (comma separated)', p.colors)}
        <div class="field"><label for="pf-desc">Description</label><textarea id="pf-desc" rows="5">${esc(p.description)}</textarea></div>
        <div class="field"><label>Photos (the first one is the main photo)</label>
          <div class="image-list" id="pf-images"></div>
          <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap">
            <label class="btn secondary small" style="margin:0;color:var(--text)">Upload photos<input type="file" id="pf-upload" accept="image/*" multiple hidden></label>
            <input id="pf-url" placeholder="…or paste an image URL" style="max-width:320px"><button type="button" class="btn secondary small" id="pf-add-url">Add URL</button>
          </div>
        </div>
        <div class="field"><label>3D model (customers can view it in 3D on the product page but can't download the file)</label>
          <div id="pf-model"></div>
          <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <label class="btn secondary small" style="margin:0;color:var(--text)"><span id="pf-model-btn">Upload STL, OBJ or 3MF</span><input type="file" id="pf-model-file" accept=".stl,.obj,.3mf" hidden></label>
            <label for="pf-model-unit" style="margin:0">File units</label>
            <select id="pf-model-unit" style="width:auto"><option value="mm">Millimeters</option><option value="cm">Centimeters</option><option value="in">Inches</option></select>
            <span class="muted" style="font-size:.85rem">3MF files use their own units.</span>
          </div>
        </div>
        <label class="check field"><input type="checkbox" id="pf-active" ${p.active ? 'checked' : ''}> Visible in the shop</label>
        <label class="check field"><input type="checkbox" id="pf-featured" ${p.featured ? 'checked' : ''}> Featured</label>
        <div id="pf-msg"></div>
        <div style="display:flex;gap:10px">
          <button class="btn">${isNew ? 'Add product' : 'Save changes'}</button>
          <button type="button" class="btn secondary" id="pf-cancel">Cancel</button>
          ${isNew ? '' : '<button type="button" class="btn danger" id="pf-delete" style="margin-left:auto">Delete</button>'}
        </div>
      </form>`;
    box.scrollIntoView({ behavior: 'smooth' });

    const drawModel = () => {
      const m = p.model;
      $('#pf-model').innerHTML = m ? `
        <div class="panel" style="margin:0;padding:12px 14px;display:flex;gap:12px;align-items:center;flex-wrap:wrap">
          <div style="margin-right:auto"><strong>${esc(m.fileName)}</strong>
            <div class="muted" style="font-size:.85rem">${m.metrics.sizeMm.map((n) => n.toFixed(1)).join(' × ')} mm · ${(m.metrics.volumeMm3 / 1000).toFixed(1)} cm³ · ${m.metrics.triangles.toLocaleString()} triangles · ${fmtSize(m.size)}</div></div>
          ${p.id && !isNew && m === savedModel ? `<a class="btn secondary small" href="/product?id=${encodeURIComponent(p.id)}" target="_blank">Preview on the site ↗</a>
          <a class="btn secondary small" href="/api/admin/models/${encodeURIComponent(m.id)}/download">Download original</a>` : '<span class="muted" style="font-size:.85rem">Save the product to publish it</span>'}
          <button type="button" class="btn danger small" id="pf-model-remove">Remove</button>
        </div>` : '<div class="muted" style="font-size:.9rem">No 3D model.</div>';
      $('#pf-model-btn').textContent = m ? 'Replace model' : 'Upload STL, OBJ or 3MF';
      $('#pf-model-remove')?.addEventListener('click', () => { p.model = null; drawModel(); });
    };
    const savedModel = p.model || null;
    drawModel();
    $('#pf-model-file').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (!file) return;
      const fd = new FormData();
      fd.append('file', file);
      fd.append('unit', $('#pf-model-unit').value);
      $('#pf-model').innerHTML = '<div class="muted">Uploading and preparing the 3D preview…</div>';
      try {
        p.model = await call('/api/admin/models', { method: 'POST', body: fd });
      } catch (err) { flash($('#pf-msg'), err.message, 'error'); }
      drawModel();
    });

    const drawImages = () => {
      $('#pf-images').innerHTML = p.images.map((u, i) => `<div class="img"><img src="${esc(sized(u, 160))}" alt="" title="Click to make main photo" data-main="${i}"><button type="button" data-del="${i}" title="Remove">×</button></div>`).join('');
    };
    drawImages();
    $('#pf-images').addEventListener('click', (e) => {
      if (e.target.dataset.del) { p.images.splice(Number(e.target.dataset.del), 1); drawImages(); }
      else if (e.target.dataset.main) { const [img] = p.images.splice(Number(e.target.dataset.main), 1); p.images.unshift(img); drawImages(); }
    });
    $('#pf-upload').addEventListener('change', async (e) => {
      const fd = new FormData();
      for (const file of e.target.files) fd.append('images', file);
      try {
        const { urls } = await call('/api/admin/media', { method: 'POST', body: fd });
        p.images.push(...urls);
        drawImages();
      } catch (err) { flash($('#pf-msg'), err.message, 'error'); }
      e.target.value = '';
    });
    $('#pf-add-url').addEventListener('click', () => {
      const u = $('#pf-url').value.trim();
      if (/^(https?:\/\/|\/)/.test(u)) { p.images.push(u); $('#pf-url').value = ''; drawImages(); }
      else flash($('#pf-msg'), 'Enter a link starting with https://', 'error');
    });
    $('#pf-cancel').addEventListener('click', () => { box.innerHTML = ''; });
    $('#pf-delete')?.addEventListener('click', async () => {
      if (!confirm(`Delete ${p.name}?`)) return;
      await call(`/api/admin/products/${p.id}`, { method: 'DELETE' });
      products.splice(products.findIndex((x) => x.id === p.id), 1);
      box.innerHTML = '';
      rows();
    });
    $('#p-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = {
        name: $('#pf-name').value, category: $('#pf-category').value, price: $('#pf-price').value,
        compareAtPrice: $('#pf-compare').value, stock: $('#pf-stock').value, sortOrder: $('#pf-sort').value,
        material: $('#pf-material').value, dimensions: $('#pf-dimensions').value, weightGrams: $('#pf-weight').value, colors: $('#pf-colors').value,
        description: $('#pf-desc').value, images: p.images, model: p.model || null, active: $('#pf-active').checked, featured: $('#pf-featured').checked,
      };
      try {
        const saved = isNew
          ? await call('/api/admin/products', { method: 'POST', body })
          : await call(`/api/admin/products/${p.id}`, { method: 'PUT', body });
        const i = products.findIndex((x) => x.id === saved.id);
        if (i >= 0) products[i] = saved; else products.push(saved);
        box.innerHTML = '';
        rows();
      } catch (err) { flash($('#pf-msg'), err.message, 'error'); }
    });
  }
}

// ======================= uploads =======================

function uploadStatus(u) {
  if (u.orderId) return '<span class="badge hot">Ordered</span>';
  if (u.saved) return '<span class="badge">Saved quote</span>';
  if (u.keptAt) return '<span class="badge">In a cart</span>';
  const mins = Number(publicSettings?.quoting?.unsavedUploadExpiryMinutes) || 0;
  if (!mins) return '<span class="muted">Quote only</span>';
  const left = Math.max(0, Math.ceil((Date.parse(u.createdAt) + mins * 60000 - Date.now()) / 60000));
  return `<span class="muted">Quote only · deleted in ${left} min</span>`;
}

async function renderUploads() {
  let uploads = await call('/api/admin/uploads');
  const v = $('#view');
  v.innerHTML = `
    <div class="head"><h1>Uploaded files</h1>
      <button class="btn danger small" id="up-del-sel" disabled>Delete selected</button>
      <button class="btn secondary small" id="up-del-quotes">Delete all quote-only files</button>
    </div>
    <p class="muted">Every model customers uploaded for a quote. A file nobody added to a cart or saved is deleted automatically after the minutes set under Settings → Quoting. Files in a cart or a saved quote that never became an order are deleted after the number of days set there.</p>
    <div id="up-msg"></div>
    <div class="wrap-x"><table class="list"><thead><tr><th><input type="checkbox" id="up-all" aria-label="Select all"></th><th>File</th><th>Uploaded</th><th>Size</th><th>Dimensions (mm)</th><th>Volume</th><th>Order</th><th></th></tr></thead><tbody id="up-rows"></tbody></table></div>`;

  const selected = () => $$('#up-rows input[data-id]:checked').map((c) => c.dataset.id);
  const syncButtons = () => {
    $('#up-del-sel').disabled = selected().length === 0;
    $('#up-del-quotes').disabled = !uploads.some((u) => !u.orderId);
  };
  const draw = () => {
    $('#up-rows').innerHTML = uploads.length ? uploads.map((u) => `
      <tr>
        <td><input type="checkbox" data-id="${esc(u.id)}" aria-label="Select ${esc(u.fileName)}"></td>
        <td><strong>${esc(u.fileName)}</strong><div class="muted" style="font-size:.8rem">${u.ext.toUpperCase()}${u.ext !== '3mf' ? `, in ${esc(u.unit)}` : ''}</div></td>
        <td>${fmtDate(u.createdAt)}</td>
        <td>${fmtSize(u.size)}</td>
        <td>${u.metrics.sizeMm.map((n) => n.toFixed(1)).join(' × ')}</td>
        <td>${(u.metrics.volumeMm3 / 1000).toFixed(2)} cm³</td>
        <td>${uploadStatus(u)}</td>
        <td style="white-space:nowrap;text-align:right">
          <a class="btn secondary small" href="/api/admin/uploads/${encodeURIComponent(u.id)}/download">Download</a>
          <button class="btn danger small" data-del="${esc(u.id)}">Delete</button>
        </td>
      </tr>`).join('') : '<tr><td colspan="8" class="muted">No uploads yet.</td></tr>';
    $('#up-all').checked = false;
    syncButtons();
  };
  draw();

  async function remove(ids) {
    const list = uploads.filter((u) => ids.includes(u.id));
    if (!list.length) return;
    const ordered = list.filter((u) => u.orderId).length;
    const msg = `Delete ${list.length === 1 ? list[0].fileName : `${list.length} files`}? This can't be undone.`
      + (ordered ? `\n\n${ordered === 1 && list.length === 1 ? 'This file is' : `${ordered} of them are`} part of an order. The order stays, but you won't be able to download the model from it any more.` : '');
    if (!confirm(msg)) return;
    try {
      const r = await call('/api/admin/uploads/delete', { method: 'POST', body: { ids: list.map((u) => u.id) } });
      uploads = uploads.filter((u) => !ids.includes(u.id));
      draw();
      flash($('#up-msg'), `Deleted ${r.deleted} file${r.deleted === 1 ? '' : 's'}.`);
    } catch (err) { flash($('#up-msg'), err.message, 'error'); }
  }

  v.addEventListener('click', (e) => {
    if (e.target.dataset.del) remove([e.target.dataset.del]);
    else if (e.target.id === 'up-del-sel') remove(selected());
    else if (e.target.id === 'up-del-quotes') remove(uploads.filter((u) => !u.orderId).map((u) => u.id));
  });
  v.addEventListener('change', (e) => {
    if (e.target.id === 'up-all') for (const c of $$('#up-rows input[data-id]')) c.checked = e.target.checked;
    syncButtons();
  });
}

// ======================= account =======================

async function renderAccount() {
  const [st, users] = await Promise.all([call('/api/admin/status'), call('/api/admin/users')]);
  $('#view').innerHTML = `
    <div class="head"><h1>Account</h1></div>
    <form class="panel" id="acc" style="max-width:520px">
      <h2>Your login</h2>
      <div class="field"><label for="acc-user">Username</label><input id="acc-user" value="${esc(st.username)}" autocomplete="username"></div>
      <div class="field"><label for="acc-new">New password (leave blank to keep)</label><input id="acc-new" type="password" autocomplete="new-password"></div>
      <div class="field"><label for="acc-new2">Repeat new password</label><input id="acc-new2" type="password" autocomplete="new-password"></div>
      <div class="field"><label for="acc-cur">Current password</label><input id="acc-cur" type="password" autocomplete="current-password" required></div>
      <div id="acc-msg"></div>
      <button class="btn">Save</button>
      <p class="muted" style="font-size:.85rem">Saving logs you out on your other devices.</p>
    </form>

    <div class="panel" id="tfa" style="max-width:520px">
      <h2>Two-step login ${st.twoStep ? '<span class="badge pay ok">On</span>' : '<span class="badge pay warn">Off</span>'}</h2>
      <p class="muted" style="font-size:.92rem">${st.twoStep
        ? `After your password, you also type a code from the authenticator app on your phone. You have ${st.recoveryLeft} recovery code${st.recoveryLeft === 1 ? '' : 's'} left.`
        : 'Recommended now that the shop is on the internet. After your password, you also type a 6-digit code from an app on your phone (Google Authenticator, 1Password, Authy, or the iPhone Passwords app), so a stolen password alone is not enough.'}</p>
      <div class="field"><label for="tfa-pass">Current password</label><input id="tfa-pass" type="password" autocomplete="current-password"></div>
      ${st.twoStep
        ? '<button type="button" class="btn secondary" id="tfa-codes">Make new recovery codes</button> <button type="button" class="btn danger" id="tfa-off">Turn off</button>'
        : '<button type="button" class="btn" id="tfa-start">Turn on two-step login</button>'}
      <div id="tfa-step"></div>
      <div id="tfa-msg"></div>
    </div>

    <div class="panel" style="max-width:720px">
      <h2>Admin users</h2>
      <p class="muted" style="font-size:.9rem">Everyone here can log in to this admin area and change anything, including other users.</p>
      <table class="list"><thead><tr><th>Username</th><th>Added</th><th>Login</th><th></th></tr></thead><tbody id="u-rows"></tbody></table>
      <div id="u-msg"></div>
      <form id="u-add" style="margin-top:18px">
        <h3 style="font-size:1rem">Add a user</h3>
        <div class="row">
          <div class="field"><label for="u-name">Username</label><input id="u-name" autocomplete="off" required></div>
          <div class="field"><label for="u-pass">Password (10+ characters)</label><input id="u-pass" type="password" autocomplete="new-password" required></div>
          <div class="field"><label for="u-pass2">Repeat password</label><input id="u-pass2" type="password" autocomplete="new-password" required></div>
        </div>
        <button class="btn">Add user</button>
      </form>
      <p class="muted" style="font-size:.85rem;margin-top:14px">Locked out completely? On the computer running the site, run <code>npm run create-admin</code> to add a user or set a new password, then restart the site.</p>
    </div>`;

  const drawUsers = () => {
    $('#u-rows').innerHTML = users.map((u) => `
      <tr>
        <td><strong>${esc(u.username)}</strong>${u.you ? ' <span class="badge">you</span>' : ''}</td>
        <td>${u.createdAt ? fmtDate(u.createdAt) : '<span class="muted">—</span>'}</td>
        <td>${u.twoStep ? '<span class="badge pay ok">Two-step on</span>' : '<span class="muted" style="font-size:.85rem">Password only</span>'}</td>
        <td style="text-align:right;white-space:nowrap">${u.you ? '' : `
          ${u.twoStep ? `<button class="btn secondary small" data-tfaoff="${u.id}" title="For a user who lost their phone and recovery codes">Turn off two-step</button>` : ''}
          <button class="btn secondary small" data-reset="${u.id}">Set new password</button>
          <button class="btn danger small" data-del="${u.id}">Remove</button>`}</td>
      </tr>`).join('');
  };
  drawUsers();

  $('#u-rows').addEventListener('click', async (e) => {
    const { reset, del, tfaoff } = e.target.dataset;
    const u = users.find((x) => x.id === (reset || del || tfaoff));
    if (!u) return;
    try {
      if (tfaoff) {
        if (!confirm(`Turn off two-step login for ${u.username}? They can log in with just their password until they turn it on again.`)) return;
        await call(`/api/admin/users/${u.id}/2fa-off`, { method: 'POST' });
        u.twoStep = false;
        drawUsers();
        flash($('#u-msg'), `Two-step login turned off for ${u.username}.`);
      } else if (del) {
        if (!confirm(`Remove ${u.username}? They will no longer be able to log in.`)) return;
        await call(`/api/admin/users/${u.id}`, { method: 'DELETE' });
        users.splice(users.indexOf(u), 1);
        drawUsers();
        flash($('#u-msg'), `${u.username} removed.`);
      } else {
        const pw = prompt(`New password for ${u.username} (at least 10 characters). They will be logged out everywhere.`);
        if (!pw) return;
        await call(`/api/admin/users/${u.id}/password`, { method: 'POST', body: { password: pw } });
        flash($('#u-msg'), `New password set for ${u.username}.`);
      }
    } catch (err) { flash($('#u-msg'), err.message, 'error'); }
  });

  $('#u-add').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      if ($('#u-pass').value !== $('#u-pass2').value) throw new Error('The passwords do not match.');
      const u = await call('/api/admin/users', { method: 'POST', body: { username: $('#u-name').value, password: $('#u-pass').value } });
      users.push(u);
      drawUsers();
      for (const id of ['#u-name', '#u-pass', '#u-pass2']) $(id).value = '';
      flash($('#u-msg'), `${u.username} can now log in at /admin.`);
    } catch (err) { flash($('#u-msg'), err.message, 'error'); }
  });

  $('#acc').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      if ($('#acc-new').value !== $('#acc-new2').value) throw new Error('The new passwords do not match.');
      await call('/api/admin/account', { method: 'POST', body: { username: $('#acc-user').value, newPassword: $('#acc-new').value, currentPassword: $('#acc-cur').value } });
      for (const id of ['#acc-new', '#acc-new2', '#acc-cur']) $(id).value = '';
      flash($('#acc-msg'), 'Saved.');
    } catch (err) { flash($('#acc-msg'), err.message, 'error'); }
  });

  const showCodes = (codes, intro) => {
    $('#tfa-step').innerHTML = `<div class="notice info" style="margin-top:14px"><p style="margin:0 0 8px">${esc(intro)}</p>
      <pre class="recovery-codes">${codes.map(esc).join('\n')}</pre>
      <p style="margin:8px 0 0;font-size:.9rem">Each code works once. Keep them somewhere safe, away from your phone (printed, or in a password manager).</p>
      <button type="button" class="btn secondary small" id="tfa-copy" style="margin-top:8px">Copy codes</button> <button type="button" class="btn small" id="tfa-done" style="margin-top:8px">I saved them</button></div>`;
    $('#tfa-copy').onclick = () => navigator.clipboard?.writeText(codes.join('\n'));
    $('#tfa-done').onclick = () => openTab('account');
  };
  $('#tfa-start')?.addEventListener('click', async () => {
    try {
      const r = await call('/api/admin/2fa/start', { method: 'POST', body: { currentPassword: $('#tfa-pass').value } });
      $('#tfa-step').innerHTML = `<ol class="tfa-steps">
        <li>Open your authenticator app and add an account by scanning this code:<div class="qr">${r.qrSvg}</div>
          <span class="muted" style="font-size:.85rem">Can't scan? Type this key instead: <code>${esc(r.secret.match(/.{1,4}/g).join(' '))}</code></span></li>
        <li><label for="tfa-code">Type the 6-digit code the app shows</label>
          <div class="inline-input" style="max-width:280px"><input id="tfa-code" inputmode="numeric" autocomplete="one-time-code" style="text-transform:none"><button type="button" class="btn" id="tfa-confirm">Turn on</button></div></li></ol>`;
      $('#tfa-code').focus();
      $('#tfa-confirm').onclick = async () => {
        try {
          const done = await call('/api/admin/2fa/enable', { method: 'POST', body: { code: $('#tfa-code').value } });
          $('#tfa-pass').value = '';
          showCodes(done.recoveryCodes, 'Two-step login is on. If you ever lose your phone, these recovery codes get you in:');
        } catch (err) { flash($('#tfa-msg'), err.message, 'error'); }
      };
    } catch (err) { flash($('#tfa-msg'), err.message, 'error'); }
  });
  $('#tfa-codes')?.addEventListener('click', async () => {
    try {
      const r = await call('/api/admin/2fa/recovery', { method: 'POST', body: { currentPassword: $('#tfa-pass').value } });
      showCodes(r.recoveryCodes, 'New recovery codes. The old ones no longer work:');
    } catch (err) { flash($('#tfa-msg'), err.message, 'error'); }
  });
  $('#tfa-off')?.addEventListener('click', async () => {
    if (!confirm('Turn off two-step login? Your password alone will be enough to log in.')) return;
    try {
      await call('/api/admin/2fa/disable', { method: 'POST', body: { currentPassword: $('#tfa-pass').value } });
      openTab('account');
    } catch (err) { flash($('#tfa-msg'), err.message, 'error'); }
  });
}

// ======================= settings =======================

const SECTION_TITLES = {
  general: 'General', appearance: 'Appearance', announcement: 'Announcement bar', home: 'Home page', store: 'Shop', quoting: 'Quoting', keychains: 'Keychains',
  pricing: 'Pricing', printer: 'Printer', materials: 'Materials', infillOptions: 'Infill options', layerHeights: 'Layer heights',
  finishes: 'Finishes', shipping: 'Shipping', checkout: 'Checkout', orders: 'Orders', notifications: 'Email notifications',
  security: 'Security', seo: 'Search engines (SEO)', googleShopping: 'Google Shopping', social: 'Social links', legal: 'Terms & policies',
  payments: 'Payments (Stripe)', discounts: 'Discount codes', giftCards: 'Gift cards', customers: 'Customer accounts', cartReminders: 'Cart reminder emails', newsletter: 'Email sign-up', phoneAlerts: 'Phone alerts', backups: 'Backups',
};
const SELECTS = {
  'quoting.defaultUnit': [['mm', 'Millimeters'], ['cm', 'Centimeters'], ['in', 'Inches']],
  'discounts.type': [['percent', 'Percent off'], ['amount', 'Amount off']],
  'store.defaultSort': [['featured', 'Featured'], ['newest', 'Newest'], ['price-asc', 'Price: low to high'], ['price-desc', 'Price: high to low'], ['name', 'Name']],
};
const LABEL_FIXES = { mm: 'mm', mb: 'MB', gcm3: '(g/cm³)', kg: 'kg', cm2: 'cm²', mm3: 'mm³', url: 'URL', px: '(px)', css: 'CSS', smtp: 'SMTP', seo: 'SEO', id: 'ID', hero3d: 'hero 3D shape', xmm: 'X (mm)', ymm: 'Y (mm)', zmm: 'Z (mm)', sec: 'second', tpu: 'TPU', cta: 'call-to-action', faq: 'FAQ', og: 'link preview', stl: 'STL', '3mf': '3MF' };

function labelFor(key) {
  const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(' ');
  const out = words.map((w) => LABEL_FIXES[w.toLowerCase()] || w.toLowerCase()).join(' ').replace(/ per /g, ' per ');
  return out.charAt(0).toUpperCase() + out.slice(1);
}

const isImageUrl = (key) => /^(logoUrl|faviconUrl|heroImageUrl|ogImageUrl|imageUrl)$/.test(key);
const uploadBtn = (targetId) => `<label class="btn secondary small upload-btn" title="Upload a picture">Upload<input type="file" accept="image/*" hidden data-upload-for="${targetId}"></label>`;
const previewImg = (url) => (/^(\/media\/|https?:\/\/)/.test(url || '') ? `<img class="url-preview" src="${esc(sized(url, 160))}" alt="">` : '');

const isLongText = (key) => key !== 'fromAddress' && key !== 'placeholderText' && /(text|message|css|description|intro|disclaimer|instructions|address|subtitle)$/i.test(key);
const isColor = (key) => /color$/i.test(key) && !/^default(Base|Text)Color$/.test(key);

function getAt(obj, path) { return path.reduce((o, k) => o?.[k], obj); }
function setAt(obj, path, value) {
  const last = path[path.length - 1];
  getAt(obj, path.slice(0, -1))[last] = value;
}

async function renderSettings() {
  const meta = await call('/api/admin/settings');
  let draft = structuredClone(meta.settings);
  let dirty = false;
  const v = $('#view');

  leaveGuard = () => !dirty || confirm('You have unsaved settings. Leave without saving?');
  window.onbeforeunload = () => (dirty ? true : undefined);

  const markDirty = (on = true) => {
    dirty = on;
    const st = $('#sb-status');
    st.textContent = on ? 'Unsaved changes' : 'All changes saved';
    st.classList.toggle('dirty', on);
  };

  function fieldHtml(path, value) {
    const key = path[path.length - 1];
    const p = path.join('.');
    const id = `s-${p.replace(/\W/g, '-')}`;
    const help = meta.help[p] ? `<div class="help">${esc(meta.help[p])}</div>` : '';
    if (typeof value === 'boolean') {
      return `<div class="field"><label class="check"><input type="checkbox" id="${id}" data-path="${esc(JSON.stringify(path))}" ${value ? 'checked' : ''}> ${esc(labelFor(key))}</label>${help}</div>`;
    }
    let input;
    if (SELECTS[p]) {
      input = `<select id="${id}" data-path="${esc(JSON.stringify(path))}">${SELECTS[p].map(([val, l]) => `<option value="${val}" ${val === value ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
    } else if (['orders.defaultStatus', 'orders.awaitingPaymentStatus', 'orders.cancelledStatus'].includes(p)) {
      input = `<select id="${id}" data-path="${esc(JSON.stringify(path))}">${draft.orders.statuses.map((s) => `<option ${s === value ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>`;
    } else if (Array.isArray(value)) {
      input = `<input id="${id}" data-path="${esc(JSON.stringify(path))}" data-list="1" value="${esc(value.join(', '))}">`;
    } else if (typeof value === 'number') {
      input = `<input id="${id}" type="number" step="any" data-path="${esc(JSON.stringify(path))}" value="${value}">`;
    } else if (isColor(key)) {
      input = `<div class="color-input"><input type="color" data-mirror="${id}" value="${/^#[0-9a-f]{6}$/i.test(value) ? value : '#000000'}"><input id="${id}" data-path="${esc(JSON.stringify(path))}" value="${esc(value)}"></div>`;
    } else if (isLongText(key)) {
      return `<div class="field wide"><label for="${id}">${esc(labelFor(key))}</label><textarea id="${id}" rows="${key === 'customCss' ? 6 : 3}" data-path="${esc(JSON.stringify(path))}">${esc(value)}</textarea>${help}</div>`;
    } else {
      input = `<input id="${id}" type="${/password|secretkey|webhooksecret/i.test(key) ? 'password' : /email/i.test(key) ? 'email' : 'text'}" autocomplete="off" data-path="${esc(JSON.stringify(path))}" value="${esc(value)}">`;
      if (isImageUrl(key)) input = `<div class="url-upload">${input}${uploadBtn(id)}</div>${previewImg(value)}`;
    }
    return `<div class="field"><label for="${id}">${esc(labelFor(key))}</label>${input}${help}</div>`;
  }

  function tableHtml(path, rows, title) {
    const p = path.join('.');
    const template = meta.rowTemplates[p] || rows[0] || {};
    const cols = Object.keys(template);
    const cell = (rowPath, key, val) => {
      const dp = esc(JSON.stringify([...rowPath, key]));
      if (typeof template[key] === 'boolean') return `<input type="checkbox" data-path="${dp}" ${val ? 'checked' : ''}>`;
      if (typeof template[key] === 'number') return `<input type="number" step="any" data-path="${dp}" value="${val}" style="width:84px">`;
      if (/description|colors|text|answer|question/i.test(key)) return `<textarea rows="2" data-path="${dp}">${esc(val)}</textarea>`;
      if (isImageUrl(key)) {
        const cid = `c-${[...rowPath, key].join('-').replace(/\W/g, '-')}`;
        return `<div class="url-upload">${previewImg(val)}<input id="${cid}" data-path="${dp}" value="${esc(val)}" style="min-width:180px">${uploadBtn(cid)}</div>`;
      }
      const sel = SELECTS[`${p}.${key}`];
      if (sel) return `<select data-path="${dp}">${sel.map(([x, l]) => `<option value="${x}" ${x === val ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
      if (key === 'startsOn' || key === 'endsOn') return `<input type="date" data-path="${dp}" value="${esc(val)}">`;
      if (key === 'icon') return `<input data-path="${dp}" value="${esc(val)}" style="width:64px;text-align:center;font-size:1.2rem">`;
      return `<input data-path="${dp}" value="${esc(val)}" style="${key === 'id' ? 'width:110px' : ''}">`;
    };
    return `
      <div class="subtable">
        ${title ? `<h3>${esc(title)}</h3>` : ''}
        ${meta.help[p] ? `<div class="help" style="margin-bottom:6px">${esc(meta.help[p])}</div>` : ''}
        <div class="wrap-x"><table class="edit">
          <thead><tr>${cols.map((c) => `<th>${esc(labelFor(c))}</th>`).join('')}<th></th></tr></thead>
          <tbody>${rows.map((row, i) => `<tr>${cols.map((c) => `<td>${cell([...path, i], c, row[c] ?? template[c])}</td>`).join('')}
            <td style="white-space:nowrap">
              <button type="button" class="btn secondary small" data-move='${esc(JSON.stringify({ path, i, d: -1 }))}' title="Move up" ${i === 0 ? 'disabled' : ''}>↑</button>
              <button type="button" class="btn secondary small" data-move='${esc(JSON.stringify({ path, i, d: 1 }))}' title="Move down" ${i === rows.length - 1 ? 'disabled' : ''}>↓</button>
              <button type="button" class="btn secondary small" data-remove='${esc(JSON.stringify({ path, i }))}' title="Remove">Remove</button>
            </td></tr>`).join('')}</tbody>
        </table></div>
        <button type="button" class="btn secondary small" style="margin-top:6px" data-add='${esc(JSON.stringify(path))}'>+ Add row</button>
      </div>`;
  }

  function sectionHtml(key) {
    const value = draft[key];
    let body;
    if (Array.isArray(value)) {
      body = tableHtml([key], value);
    } else {
      body = Object.entries(value).map(([k, val]) => {
        if (Array.isArray(val) && (val.length ? typeof val[0] === 'object' : meta.rowTemplates[`${key}.${k}`])) return tableHtml([key, k], val, labelFor(k));
        return fieldHtml([key, k], val);
      }).join('');
    }
    const extra = key === 'notifications'
      ? `<div class="wide" style="display:flex;gap:8px;align-items:end;margin-top:8px"><div class="field" style="margin:0;flex:1;max-width:320px"><label for="test-to">Send a test email to</label><input id="test-to" type="email" value="${esc(draft.notifications.notifyAdminEmail)}"></div><button type="button" class="btn secondary" id="test-email">Send test</button><span id="test-msg" class="muted"></span></div><p class="help wide">Save your settings before sending a test.</p>`
      : key === 'phoneAlerts'
        ? `<div class="wide" style="display:flex;gap:8px;align-items:center;margin-top:8px;flex-wrap:wrap"><button type="button" class="btn secondary" id="test-alert">Send test alert</button><span id="alert-msg" class="muted"></span></div>
          <p class="help wide">On your phone: install <strong>ntfy</strong>, tap <strong>+</strong>, enter the topic <code>${esc(draft.phoneAlerts.topic)}</code>${draft.phoneAlerts.server && draft.phoneAlerts.server !== 'https://ntfy.sh' ? ` and the server ${esc(draft.phoneAlerts.server)}` : ''}, and subscribe. Save your settings before testing.</p>`
        : '';
    return `
      <section class="panel settings-section" id="sec-${key}">
        <div class="section-head"><h2>${esc(SECTION_TITLES[key] || labelFor(key))}</h2>
          <button type="button" class="btn secondary small" data-reset="${key}">Reset to defaults</button></div>
        <div class="fields">${body}${extra}</div>
      </section>`;
  }

  function draw() {
    const keys = Object.keys(meta.defaults);
    const scroll = window.scrollY;
    v.innerHTML = `
      <div class="head"><h1>Settings</h1>
        <button type="button" class="btn secondary small" id="export">Download backup</button>
        <label class="btn secondary small" style="margin:0;color:var(--text)">Restore backup<input type="file" id="import" accept="application/json,.json" hidden></label>
        <button type="button" class="btn secondary small" id="reset-all">Reset everything</button>
      </div>
      <div id="settings-msg"></div>
      <div class="settings-layout">
        <nav class="settings-sections">${keys.map((k) => `<a href="#settings" data-jump="${k}">${esc(SECTION_TITLES[k] || labelFor(k))}</a>`).join('')}</nav>
        <form id="settings-form" novalidate>${keys.map(sectionHtml).join('')}</form>
      </div>
      <div class="savebar"><span class="status" id="sb-status"></span>
        <button type="button" class="btn secondary" id="discard">Discard changes</button>
        <button type="button" class="btn" id="save">Save settings</button></div>`;
    markDirty(dirty);
    window.scrollTo(0, scroll);
  }
  draw();

  // keep the draft in step with the form
  v.addEventListener('input', (e) => {
    const t = e.target;
    if (t.dataset.mirror) {
      const target = $(`#${t.dataset.mirror}`);
      target.value = t.value;
      target.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    if (!t.dataset.path) return;
    const path = JSON.parse(t.dataset.path);
    let val;
    if (t.type === 'checkbox') val = t.checked;
    else if (t.type === 'number') val = t.value === '' ? 0 : Number(t.value);
    else if (t.dataset.list) val = t.value.split(',').map((x) => x.trim()).filter(Boolean);
    else val = t.value;
    setAt(draft, path, val);
    if (isColor(path[path.length - 1]) && /^#[0-9a-f]{6}$/i.test(val)) {
      const picker = t.parentElement.querySelector('input[type="color"]');
      if (picker) picker.value = val;
    }
    markDirty();
  });
  v.addEventListener('change', (e) => {
    // a new status list changes the default-status choices
    if (e.target.dataset.path === JSON.stringify(['orders', 'statuses'])) draw();
  });

  v.addEventListener('click', async (e) => {
    const t = e.target;
    if (t.dataset.jump) {
      e.preventDefault();
      $(`#sec-${t.dataset.jump}`).scrollIntoView({ behavior: 'smooth' });
    } else if (t.dataset.add) {
      const path = JSON.parse(t.dataset.add);
      getAt(draft, path).push(structuredClone(meta.rowTemplates[path.join('.')] || {}));
      markDirty(); draw();
    } else if (t.dataset.remove) {
      const { path, i } = JSON.parse(t.dataset.remove);
      getAt(draft, path).splice(i, 1);
      markDirty(); draw();
    } else if (t.dataset.move) {
      const { path, i, d } = JSON.parse(t.dataset.move);
      const list = getAt(draft, path);
      [list[i], list[i + d]] = [list[i + d], list[i]];
      markDirty(); draw();
    } else if (t.dataset.reset) {
      if (!confirm(`Reset "${SECTION_TITLES[t.dataset.reset]}" to its defaults? This is saved right away.`)) return;
      const res = await call('/api/admin/settings/reset', { method: 'POST', body: { section: t.dataset.reset } });
      const keepDirty = dirty;
      draft[t.dataset.reset] = res.settings[t.dataset.reset];
      meta.settings = res.settings;
      dirty = keepDirty;
      draw();
      flash($('#settings-msg'), `${SECTION_TITLES[t.dataset.reset]} reset to defaults.`);
    } else if (t.id === 'reset-all') {
      if (!confirm('Reset ALL settings to their defaults? Products, orders and your login are kept.')) return;
      const res = await call('/api/admin/settings/reset', { method: 'POST', body: {} });
      meta.settings = res.settings;
      draft = structuredClone(res.settings);
      dirty = false;
      draw();
      flash($('#settings-msg'), 'All settings reset to defaults.');
    } else if (t.id === 'save') {
      try {
        const res = await call('/api/admin/settings', { method: 'PUT', body: draft });
        meta.settings = res.settings;
        draft = structuredClone(res.settings);
        dirty = false;
        draw();
        publicSettings = await api('/api/public/settings');
        applyTheme(publicSettings);
        flash($('#settings-msg'), 'Settings saved. The site is using them now.');
      } catch (err) {
        flash($('#settings-msg'), err.message, 'error');
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (t.id === 'discard') {
      draft = structuredClone(meta.settings);
      dirty = false;
      draw();
    } else if (t.id === 'export') {
      location.href = '/api/admin/backup';
    } else if (t.id === 'test-alert') {
      $('#alert-msg').textContent = 'Sending…';
      try {
        await call('/api/admin/settings/test-alert', { method: 'POST' });
        $('#alert-msg').textContent = 'Sent. Check your phone.';
      } catch (err) { $('#alert-msg').textContent = err.message; }
    } else if (t.id === 'test-email') {
      $('#test-msg').textContent = 'Sending…';
      try {
        await call('/api/admin/settings/test-email', { method: 'POST', body: { to: $('#test-to').value } });
        $('#test-msg').textContent = 'Sent. Check your inbox.';
      } catch (err) { $('#test-msg').textContent = err.message; }
    }
  });

  v.addEventListener('change', async (e) => {
    const up = e.target.dataset.uploadFor;
    if (up && e.target.files[0]) {
      const btn = e.target.parentElement;
      const fd = new FormData();
      fd.append('images', e.target.files[0]);
      btn.classList.add('busy');
      try {
        const j = await call('/api/admin/media', { method: 'POST', body: fd });
        const input = $(`#${up}`);
        input.value = j.urls[0];
        input.dispatchEvent(new Event('input', { bubbles: true }));
        draw();
        flash($('#settings-msg'), 'Picture uploaded. Save settings to use it.');
      } catch (err) {
        flash($('#settings-msg'), err.message, 'error');
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } finally { btn.classList.remove('busy'); }
      return;
    }
    if (e.target.id !== 'import' || !e.target.files[0]) return;
    try {
      const backup = JSON.parse(await e.target.files[0].text());
      const withProducts = Array.isArray(backup.products) && backup.products.length
        && confirm(`Also replace your products with the ${backup.products.length} in this backup? Cancel restores settings only.`);
      await call(`/api/admin/restore${withProducts ? '?products=1' : ''}`, { method: 'POST', body: backup });
      const fresh = await call('/api/admin/settings');
      meta.settings = fresh.settings;
      draft = structuredClone(fresh.settings);
      dirty = false;
      draw();
      flash($('#settings-msg'), 'Backup restored.');
    } catch (err) {
      flash($('#settings-msg'), `Could not restore: ${err.message}`, 'error');
    }
  });
}

start();
