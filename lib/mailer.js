'use strict';

// A color code from the settings, or the fallback.
const hex = (c, fallback) => (/^#[0-9a-f]{3,8}$/i.test(String(c || '').trim()) ? String(c).trim() : fallback);

// Order emails: a confirmation for the customer, a notice for you, and
// updates when you change an order's status. Each has a plain-text and a
// simple branded HTML version.

const nodemailer = require('nodemailer');
const { itemTitle, itemDetail } = require('./payments');

function transport(n) {
  return nodemailer.createTransport({
    host: n.smtpHost,
    port: Number(n.smtpPort) || 587,
    secure: Boolean(n.smtpSecure),
    auth: n.smtpUser ? { user: n.smtpUser, pass: n.smtpPassword } : undefined,
  });
}

const ready = (n) => n.emailEnabled && n.smtpHost && n.fromAddress;

function fmt(settings, v) {
  return `${settings.general.currencySymbol}${Number(v).toFixed(2)}`;
}

const h = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function totalsRows(settings, t) {
  return [
    ['Subtotal', fmt(settings, t.subtotal)],
    t.discount ? [`Discount (${t.discountCode})`, `-${fmt(settings, t.discount)}`] : null,
    t.minimumAdjustment ? ['Minimum order adjustment', fmt(settings, t.minimumAdjustment)] : null,
    [t.shippingName, t.shipping ? fmt(settings, t.shipping) : 'Free'],
    t.tax ? ['Tax', fmt(settings, t.tax)] : null,
    t.giftCard ? [`Gift card (${t.giftCardCode})`, `-${fmt(settings, t.giftCard)}`] : null,
    ['Total', fmt(settings, t.total)],
  ].filter(Boolean);
}

function orderText(settings, order) {
  const lines = order.items.map((i) => {
    const detail = itemDetail(i);
    return `  ${i.quantity} x ${itemTitle(i)}${detail ? ` - ${detail}` : ''}: ${fmt(settings, i.lineTotal)}`;
  });
  return [`Order ${order.number}`, '', ...lines, '', ...totalsRows(settings, order.totals).map(([k, v]) => `${k}: ${v}`),
    ...(order.shipBy ? ['', `Expected to ship by ${shipDay(settings, order.shipBy)}`] : [])].join('\n');
}

function orderHtml(settings, order, { showShipBy = true } = {}) {
  const rows = order.items.map((i) => {
    const detail = itemDetail(i);
    return `<tr><td style="padding:8px 0;border-bottom:1px solid #eee">${i.quantity} × <strong>${h(itemTitle(i))}</strong>${detail ? `<div style="color:#6f655f;font-size:13px">${h(detail)}</div>` : ''}</td>
      <td style="padding:8px 0;border-bottom:1px solid #eee;text-align:right;white-space:nowrap">${h(fmt(settings, i.lineTotal))}</td></tr>`;
  }).join('');
  const totals = totalsRows(settings, order.totals).map(([k, v], n, all) => {
    const last = n === all.length - 1;
    return `<tr><td style="padding:4px 0;${last ? 'font-weight:800;font-size:16px' : 'color:#6f655f'}">${h(k)}</td><td style="padding:4px 0;text-align:right;${last ? 'font-weight:800;font-size:16px' : ''}">${h(v)}</td></tr>`;
  }).join('');
  return `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse">${rows}</table>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;margin-top:8px">${totals}</table>
    ${showShipBy && order.shipBy ? `<p style="margin:14px 0 0">📦 Expected to ship by <strong>${h(shipDay(settings, order.shipBy))}</strong></p>` : ''}`;
}

// "Tue, Jan 6" from 2026-01-06, in the shop's language.
function shipDay(settings, iso) {
  try {
    return new Date(`${iso}T12:00:00`).toLocaleDateString(settings.general.locale || 'en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  } catch { return iso; }
}

// Wraps content in a simple card in the shop's colors.
function layout(settings, { heading, intro, body = '', button, footnote = '' }) {
  const a = settings.appearance;
  const g = settings.general;
  const logo = /^https?:\/\//.test(a.logoUrl) ? a.logoUrl : a.logoUrl && g.publicUrl ? g.publicUrl + a.logoUrl : '';
  return `<!DOCTYPE html><html><body style="margin:0;background:${hex(a.backgroundColor, '#f6f6f6')};font-family:Helvetica,Arial,sans-serif;color:${hex(a.textColor, '#222222')}">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:28px 12px">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:560px">
      <tr><td style="padding:0 4px 16px;font-size:20px;font-weight:800">${logo ? `<img src="${h(logo)}" alt="" height="36" style="vertical-align:middle;margin-right:8px">` : ''}${h(g.siteName)}</td></tr>
      <tr><td style="background:${h(a.surfaceColor)};border-radius:16px;padding:28px;border:1px solid #eee">
        <h1 style="margin:0 0 10px;font-size:22px">${h(heading)}</h1>
        ${intro ? `<p style="margin:0 0 18px;line-height:1.5;color:${h(a.mutedTextColor)}">${intro}</p>` : ''}
        ${body}
        ${button ? `<p style="margin:24px 0 4px"><a href="${h(button.url)}" style="background:${hex(a.primaryColor, '#e0562b')};color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:999px;display:inline-block">${h(button.label)}</a></p>` : ''}
        ${footnote ? `<p style="font-size:12px;color:${h(a.mutedTextColor)};margin:22px 0 0;line-height:1.5">${footnote}</p>` : ''}
      </td></tr>
      <tr><td style="padding:16px 4px;color:${h(a.mutedTextColor)};font-size:12px;line-height:1.5">${h(g.siteName)}${g.contactEmail ? ` · ${h(g.contactEmail)}` : ''}${g.contactPhone ? ` · ${h(g.contactPhone)}` : ''}${g.businessAddress ? `<br>${h(g.businessAddress)}` : ''}</td></tr>
    </table>
  </td></tr></table></body></html>`;
}

// true when every email went out.
async function sendAll(jobs) {
  const results = await Promise.allSettled(jobs);
  for (const r of results) if (r.status === 'rejected') console.error('Email failed:', r.reason.message);
  return results.every((r) => r.status === 'fulfilled');
}

// Sent when an order is confirmed: right away for pay-later orders, or once
// a card payment goes through. link: the customer's order page.
async function sendOrderEmails(settings, order, { link = '', adminUrl = '', attachments = [], keychainLinks = [] } = {}) {
  const n = settings.notifications;
  if (!ready(n)) return;
  const t = transport(n);
  const c = order.customer;
  const paid = order.payment?.status === 'paid';
  const jobs = [];
  if (n.notifyAdminEmail) {
    const kcText = keychainLinks.length
      ? `\n\nKeychain print files (${attachments.length ? 'attached to this email and ' : ''}available in Admin):\n${keychainLinks.map((k) => `- ${k.label}: ${k.stlUrl} (3MF: ${k.mfUrl})`).join('\n')}`
      : '';
    const kcHtml = keychainLinks.length
      ? `<div style="margin:18px 0 0;padding:14px 16px;border-radius:10px;background:#f7f5f0;border:1px solid #e5e0d8">
          <div style="font-weight:700;margin-bottom:8px">Keychain Print Files${attachments.length ? ' (STL attached)' : ''}</div>
          ${keychainLinks.map((k) => `<div style="margin:6px 0;font-size:13px"><strong>${h(k.label)}</strong><br>
            <a href="${h(k.stlUrl)}" style="color:${hex(settings.appearance.primaryColor, '#e04f26')};font-weight:700">Download STL</a> ·
            <a href="${h(k.mfUrl)}" style="color:${hex(settings.appearance.accentColor, '#1b7a6e')};font-weight:700">Download 3MF</a></div>`).join('')}
        </div>`
      : '';
    jobs.push(t.sendMail({
      from: n.fromAddress,
      to: n.notifyAdminEmail,
      replyTo: c.email,
      subject: `New order ${order.number} from ${c.name}${paid ? ' (paid)' : ''}`,
      text: `${orderText(settings, order)}\n\nPayment: ${paid ? 'paid by card' : 'not paid yet'}\nCustomer: ${c.name} <${c.email}>${c.phone ? `, ${c.phone}` : ''}\n${c.address ? `Address:\n${c.address}\n` : ''}${order.notes ? `\nNotes: ${order.notes}` : ''}${kcText}${adminUrl ? `\n\nOpen in Admin: ${adminUrl}` : ''}`,
      html: layout(settings, {
        heading: `New order ${order.number} (${paid ? 'Paid' : 'Unpaid / Invoice'})`,
        intro: `From <strong>${h(c.name)}</strong> (${h(c.email)})${c.phone ? ` · ${h(c.phone)}` : ''}.${c.address ? `<br><span style="white-space:pre-line">${h(c.address)}</span>` : ''}${order.notes ? `<br><br><strong>Customer notes:</strong> ${h(order.notes)}` : ''}`,
        body: orderHtml(settings, order) + kcHtml,
        button: adminUrl ? { url: adminUrl, label: 'Open in Admin' } : null,
      }),
      ...(attachments.length ? { attachments } : {}),
    }));
  }
  if (n.sendCustomerConfirmation && c.email) {
    const after = paid ? 'Your payment went through.' : settings.checkout.paymentInstructions;
    jobs.push(t.sendMail({
      from: n.fromAddress,
      to: c.email,
      replyTo: settings.general.contactEmail || undefined,
      subject: `${settings.general.siteName}: order ${order.number} confirmed`,
      text: `Hi ${c.name},\n\n${settings.checkout.thankYouMessage}\n\n${orderText(settings, order)}\n\n${after}${link ? `\n\nTrack your order: ${link}` : ''}`,
      html: layout(settings, {
        heading: `Thanks, ${c.name.split(' ')[0]}! Order ${order.number} is confirmed.`,
        intro: `${h(settings.checkout.thankYouMessage)}${after ? `<br><br>${h(after)}` : ''}`,
        body: orderHtml(settings, order),
        button: link ? { url: link, label: 'Track your order' } : null,
      }),
    }));
  }
  await sendAll(jobs);
}

// Sent when you move an order to a status listed in the settings.
async function sendStatusEmail(settings, order, { link = '' } = {}) {
  const n = settings.notifications;
  if (!ready(n) || !n.emailCustomerOnStatusChange || !order.customer.email) return false;
  if (!(n.statusEmailStatuses || []).includes(order.status)) return false;
  const c = order.customer;
  const tr = order.tracking;
  const trackLine = tr?.number ? `Tracking: ${tr.carrier ? `${tr.carrier} ` : ''}${tr.number}${tr.url ? ` (${tr.url})` : ''}` : '';
  await sendAll([transport(n).sendMail({
    from: n.fromAddress,
    to: c.email,
    replyTo: settings.general.contactEmail || undefined,
    subject: `${settings.general.siteName}: order ${order.number} is now ${order.status.toLowerCase()}`,
    text: `Hi ${c.name},\n\nYour order ${order.number} is now: ${order.status}.${trackLine ? `\n\n${trackLine}` : ''}${link ? `\n\nSee your order: ${link}` : ''}\n\nThanks for ordering from ${settings.general.siteName}!`,
    html: layout(settings, {
      heading: `Your order is now ${order.status.toLowerCase()}`,
      intro: `Hi ${h(c.name.split(' ')[0])}, here's an update on order ${h(order.number)}.${trackLine ? `<br><br><strong>${tr.carrier ? `${h(tr.carrier)} ` : ''}tracking:</strong> ${tr.url ? `<a href="${h(tr.url)}">${h(tr.number)}</a>` : h(tr.number)}` : ''}`,
      body: orderHtml(settings, order, { showShipBy: false }),
      button: link ? { url: link, label: 'See your order' } : null,
    }),
  })]);
  return true;
}

async function sendTest(settings, to) {
  const n = settings.notifications;
  if (!n.smtpHost || !n.fromAddress) throw new Error('Set an SMTP host and a from address first.');
  await transport(n).sendMail({
    from: n.fromAddress,
    to,
    subject: `${settings.general.siteName}: test email`,
    text: 'Email notifications are working.',
    html: layout(settings, { heading: 'Email is working', intro: 'This is how your order emails will look.' }),
  });
}

// A short notice to you (low stock, quote requests, new reviews).
async function sendAdminNotice(settings, { subject, text, replyTo }) {
  const n = settings.notifications;
  if (!ready(n) || !n.notifyAdminEmail) return false;
  await sendAll([transport(n).sendMail({ from: n.fromAddress, to: n.notifyAdminEmail, replyTo, subject: `${settings.general.siteName}: ${subject}`, text })]);
  return true;
}

// A branded message to a customer (gift cards). introHtml must be escaped.
// footnote must be escaped HTML. headers: extra email headers such as List-Unsubscribe.
async function sendCustomer(settings, { to, subject, heading, introHtml, text, body = '', button = null, footnote = '', headers }) {
  const n = settings.notifications;
  if (!ready(n) || !to) return false;
  const ok = await sendAll([transport(n).sendMail({
    from: n.fromAddress,
    to,
    replyTo: settings.general.contactEmail || undefined,
    subject,
    text,
    html: layout(settings, { heading, intro: introHtml, body, button, footnote }),
    ...(headers ? { headers } : {}),
  })]);
  return ok;
}

module.exports = { sendOrderEmails, sendStatusEmail, sendTest, sendAdminNotice, sendCustomer, orderText, ready, escapeHtml: h, money: fmt };
