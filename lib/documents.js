'use strict';

// The print button's script; its hash is allowed by the page's security policy.
const PRINT_SCRIPT = "document.getElementById('print-btn').addEventListener('click', () => print());";
require('./assets').allowScript(PRINT_SCRIPT);

// Printable invoice and packing slip for an order (admin only). Plain HTML
// with print styles: open it and press Print, or save as PDF.

const { itemTitle, itemDetail } = require('./payments');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function formatter(s) {
  const g = s.general;
  try {
    const f = new Intl.NumberFormat(g.locale || 'en-US', { style: 'currency', currency: g.currencyCode || 'USD' });
    return (v) => f.format(Number(v) || 0);
  } catch {
    return (v) => `${g.currencySymbol || '$'}${(Number(v) || 0).toFixed(2)}`;
  }
}

function render(s, order, type) {
  const invoice = type === 'invoice';
  const fmt = formatter(s);
  const g = s.general;
  const t = order.totals;
  const date = new Date(order.createdAt).toLocaleDateString(g.locale || 'en-US', { dateStyle: 'long' });
  const title = invoice ? `Invoice ${s.orders.invoicePrefix || ''}${order.number}` : `Packing slip ${order.number}`;
  const pay = order.payment || { method: 'invoice', status: 'due' };
  const payText = pay.status === 'paid' ? `Paid${pay.method === 'card' ? ' by card' : ''}${pay.paidAt ? ` on ${new Date(pay.paidAt).toLocaleDateString(g.locale || 'en-US')}` : ''}`
    : pay.status === 'refunded' ? 'Refunded' : pay.status === 'due' ? 'Payment due' : 'Not paid';
  const row = (k, v, strong) => `<tr class="${strong ? 'strong' : ''}"><td colspan="2" class="num">${esc(k)}</td><td class="num">${v}</td></tr>`;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>
  body { font: 14px/1.45 -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; color: #222; max-width: 760px; margin: 30px auto; padding: 0 24px; }
  header { display: flex; justify-content: space-between; gap: 20px; align-items: flex-start; border-bottom: 2px solid #222; padding-bottom: 14px; }
  h1 { font-size: 22px; margin: 0 0 4px; } h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .05em; color: #666; margin: 22px 0 6px; }
  .shop { text-align: right; white-space: pre-line; color: #444; } .shop strong { color: #222; font-size: 16px; }
  .cols { display: flex; gap: 40px; flex-wrap: wrap; } .cols > div { white-space: pre-line; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  th { text-align: left; font-size: 12px; text-transform: uppercase; color: #666; border-bottom: 1px solid #bbb; padding: 6px 4px; }
  td { padding: 7px 4px; border-bottom: 1px solid #eee; vertical-align: top; } td small { color: #666; }
  .num { text-align: right; white-space: nowrap; } tr.strong td { font-weight: 700; border-top: 2px solid #222; }
  .check { width: 16px; height: 16px; border: 1.5px solid #444; border-radius: 3px; display: inline-block; }
  .note { margin-top: 28px; color: #444; } .bar { margin: 0 0 18px; }
  @media print { .bar { display: none; } body { margin: 0 auto; } }
</style></head><body>
<div class="bar"><button id="print-btn">Print</button></div>
<header>
  <div><h1>${esc(title)}</h1><div>Order ${esc(order.number)} · ${esc(date)}</div>${invoice ? `<div><strong>${esc(payText)}</strong></div>` : ''}</div>
  <div class="shop"><strong>${esc(g.siteName)}</strong>
${esc(g.businessAddress)}${g.contactEmail ? `\n${esc(g.contactEmail)}` : ''}${g.contactPhone ? `\n${esc(g.contactPhone)}` : ''}${g.publicUrl ? `\n${esc(g.publicUrl.replace(/^https?:\/\//, ''))}` : ''}</div>
</header>
<div class="cols">
  <div><h2>${invoice ? 'Bill to' : 'Ship to'}</h2>${esc(order.customer.name)}${order.customer.address ? `\n${esc(order.customer.address)}` : ''}${invoice ? `\n${esc(order.customer.email)}` : ''}${order.customer.phone ? `\n${esc(order.customer.phone)}` : ''}</div>
  <div><h2>Delivery</h2>${esc(t.shippingName)}${order.tracking?.number ? `\n${esc(order.tracking.carrier)} ${esc(order.tracking.number)}` : ''}</div>
</div>
<h2>Items</h2>
<table>
  <thead><tr>${invoice ? '' : '<th style="width:28px"></th>'}<th>Item</th><th class="num">Qty</th>${invoice ? '<th class="num">Amount</th>' : ''}</tr></thead>
  <tbody>
    ${order.items.map((i) => `<tr>${invoice ? '' : '<td><span class="check"></span></td>'}<td>${esc(itemTitle(i))}${itemDetail(i) ? `<br><small>${esc(itemDetail(i))}</small>` : ''}</td><td class="num">${i.quantity}</td>${invoice ? `<td class="num">${fmt(i.lineTotal)}</td>` : ''}</tr>`).join('')}
    ${invoice ? [
      row('Subtotal', fmt(t.subtotal)),
      t.discount ? row(`Discount (${t.discountCode})`, `−${fmt(t.discount)}`) : '',
      t.minimumAdjustment ? row('Minimum order', fmt(t.minimumAdjustment)) : '',
      row(t.shippingName, fmt(t.shipping)),
      t.tax ? row(t.taxByStripe ? 'Tax' : `Tax (${s.pricing.taxRatePercent}%)`, fmt(t.tax)) : '',
      t.giftCard ? row(`Gift card (${t.giftCardCode})`, `−${fmt(t.giftCard)}`) : '',
      row('Total', fmt(t.total), true),
      pay.refunded ? row('Refunded', `−${fmt(pay.refunded)}`) : '',
    ].join('') : ''}
  </tbody>
</table>
${!invoice && order.notes ? `<h2>Customer notes</h2><div style="white-space:pre-line">${esc(order.notes)}</div>` : ''}
${invoice && pay.status === 'due' && s.checkout.paymentInstructions ? `<h2>How to pay</h2><div style="white-space:pre-line">${esc(s.checkout.paymentInstructions)}</div>` : ''}
${s.orders.invoiceNote ? `<p class="note">${esc(s.orders.invoiceNote)}</p>` : ''}
<script>${PRINT_SCRIPT}</script></body></html>`;
}

module.exports = { render };
