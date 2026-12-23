'use strict';

// "Ships by" dates: the usual turnaround, plus a day for every few pieces
// already waiting in the print queue, counted in working days from today (or
// from the day you're back, when the shop is closed for a while).
// public/js/common.js has the same date arithmetic for the browser.

const DAY = 86400000;

// Pieces still to print in orders that are in the print queue.
function backlog(s, orders) {
  const want = new Set(s.orders.printQueueStatuses || []);
  let pieces = 0;
  for (const o of orders) {
    if (!want.has(o.status)) continue;
    for (const i of o.items) if (i.type !== 'giftcard' && !i.printed) pieces += Number(i.quantity) || 0;
  }
  return pieces;
}

function info(s, orders) {
  const p = s.pricing;
  const per = Number(p.queuePiecesPerExtraDay) || 0;
  const pieces = backlog(s, orders);
  const extraDays = per > 0 ? Math.min(Math.max(0, Number(p.maxQueueExtraDays) || 0), Math.floor(pieces / per)) : 0;
  const closed = /^\d{4}-\d{2}-\d{2}$/.test(p.closedUntil || '') && p.closedUntil >= today() ? p.closedUntil : '';
  return { extraDays, closedUntil: closed, weekends: Boolean(p.shipOnWeekends) };
}

function today(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

// The date (YYYY-MM-DD) an order placed now should ship, for a turnaround of
// `days` working days.
function shipBy(lead, days, now = new Date()) {
  let d = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12);
  if (lead.closedUntil) {
    const [y, m, dd] = lead.closedUntil.split('-').map(Number);
    const back = new Date(y, m - 1, dd, 12);
    if (back > d) d = back;
  }
  const working = (x) => lead.weekends || (x.getDay() !== 0 && x.getDay() !== 6);
  let n = Math.max(0, Math.round((Number(days) || 0) + (lead.extraDays || 0)));
  while (n > 0) {
    d = new Date(d.getTime() + DAY);
    if (working(d)) n -= 1;
  }
  while (!working(d)) d = new Date(d.getTime() + DAY);
  return today(d);
}

// Working days an item takes before it can ship.
function itemDays(s, i) {
  if (i.type === 'giftcard') return null;
  if (i.type === 'custom') return Number(i.estimate?.turnaroundDays) || Number(s.pricing.standardTurnaroundDays) || 0;
  return Number(s.pricing.standardTurnaroundDays) || 0;
}

// Ship-by date for a cart or order: its slowest item. '' when nothing ships.
// Rush prints skip the queue, so the waiting-pieces days don't apply to them.
function forItems(s, orders, items, now) {
  const lead = info(s, orders);
  const dates = items.filter((i) => i.type !== 'giftcard')
    .map((i) => shipBy(i.options?.rush ? { ...lead, extraDays: 0 } : lead, itemDays(s, i), now));
  return dates.length ? dates.sort().pop() : '';
}

module.exports = { info, shipBy, forItems, backlog, today };
