'use strict';

const nodemailer = require('nodemailer');

function transport(n) {
  return nodemailer.createTransport({
    host: n.smtpHost,
    port: Number(n.smtpPort) || 587,
    secure: Boolean(n.smtpSecure),
    auth: n.smtpUser ? { user: n.smtpUser, pass: n.smtpPassword } : undefined,
  });
}

function fmt(settings, v) {
  return `${settings.general.currencySymbol}${Number(v).toFixed(2)}`;
}

function orderText(settings, order) {
  const lines = order.items.map((i) => {
    const desc = i.type === 'custom'
      ? `${i.fileName} - ${i.options.materialName} ${i.options.color}, ${i.options.infillLabel}, ${i.options.layerLabel}, ${i.options.finishName}${i.options.supports ? ', supports' : ''}${i.options.rush ? ', RUSH' : ''}`
      : i.type === 'keychain'
        ? `Keychain "${i.text}" - ${i.sizeName ? `${i.sizeName}, ` : ''}${i.fontName}, ${i.shapeName}, ${i.baseColor} base, ${i.textColor} letters`
        : `${i.name}${i.color ? ` (${i.color})` : ''}`;
    return `  ${i.quantity} x ${desc}: ${fmt(settings, i.lineTotal)}`;
  });
  const t = order.totals;
  return [
    `Order ${order.number}`,
    '',
    ...lines,
    '',
    `Subtotal: ${fmt(settings, t.subtotal)}`,
    t.minimumAdjustment ? `Minimum order adjustment: ${fmt(settings, t.minimumAdjustment)}` : null,
    `${t.shippingName}: ${fmt(settings, t.shipping)}`,
    t.tax ? `Tax: ${fmt(settings, t.tax)}` : null,
    `Total: ${fmt(settings, t.total)}`,
  ].filter((l) => l !== null).join('\n');
}

async function sendOrderEmails(settings, order) {
  const n = settings.notifications;
  if (!n.emailEnabled || !n.smtpHost || !n.fromAddress) return;
  const t = transport(n);
  const body = orderText(settings, order);
  const c = order.customer;
  const jobs = [];
  if (n.notifyAdminEmail) {
    jobs.push(t.sendMail({
      from: n.fromAddress,
      to: n.notifyAdminEmail,
      replyTo: c.email,
      subject: `New order ${order.number} from ${c.name}`,
      text: `${body}\n\nCustomer: ${c.name} <${c.email}>${c.phone ? `, ${c.phone}` : ''}\n${c.address ? `Address:\n${c.address}\n` : ''}${order.notes ? `\nNotes: ${order.notes}` : ''}`,
    }));
  }
  if (n.sendCustomerConfirmation && c.email) {
    jobs.push(t.sendMail({
      from: n.fromAddress,
      to: c.email,
      subject: `${settings.general.siteName}: we received order ${order.number}`,
      text: `Hi ${c.name},\n\n${settings.checkout.thankYouMessage}\n\n${body}\n\n${settings.checkout.paymentInstructions}`,
    }));
  }
  const results = await Promise.allSettled(jobs);
  for (const r of results) if (r.status === 'rejected') console.error('Email failed:', r.reason.message);
}

async function sendTest(settings, to) {
  const n = settings.notifications;
  if (!n.smtpHost || !n.fromAddress) throw new Error('Set an SMTP host and a from address first.');
  await transport(n).sendMail({ from: n.fromAddress, to, subject: `${settings.general.siteName}: test email`, text: 'Email notifications are working.' });
}

module.exports = { sendOrderEmails, sendTest };
