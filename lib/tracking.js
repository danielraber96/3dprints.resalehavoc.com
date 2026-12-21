'use strict';

// Reads a shipments spreadsheet from Pirate Ship (or another label service)
// and matches each row to an order, so tracking numbers can be filled in
// without typing. Column names vary, so they are found by what they say.

function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const s = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim())) rows.push(row);
  return rows;
}

// Carrier from the tracking number's shape, when the sheet doesn't say.
function guessCarrier(n) {
  const t = n.replace(/\s/g, '');
  if (/^1Z[0-9A-Z]{16}$/i.test(t)) return 'UPS';
  if (/^(94|93|92|95|42|82)\d{18,32}$/.test(t) || /^[A-Z]{2}\d{9}US$/i.test(t)) return 'USPS';
  if (/^\d{12}$|^\d{15}$/.test(t)) return 'FedEx';
  if (/^\d{10}$/.test(t)) return 'DHL';
  return '';
}

function column(head, ...patterns) {
  for (const re of patterns) {
    const i = head.findIndex((h) => re.test(h));
    if (i >= 0) return i;
  }
  return -1;
}

const zipOf = (o) => (o.customer.shipTo?.zip || (String(o.customer.address || '').match(/\b(\d{5})(?:-\d{4})?\b(?![\s\S]*\b\d{5}\b)/) || [])[1] || '').slice(0, 5);
const norm = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// { matches: [...], unmatched: [...], error } for the admin to check before applying.
function preview(orders, carriers, text) {
  const rows = parseCsv(text);
  if (rows.length < 2) return { error: 'The file is empty or not a spreadsheet (CSV).' };
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const iTrack = column(head, /^tracking ?(number|#|no\.?)?$/, /tracking/);
  if (iTrack < 0) return { error: 'No "Tracking" column found. In Pirate Ship, export your shipments (Reports or Ship › Shipments › Export) and upload that file.' };
  const iCarrier = column(head, /^carrier$/, /carrier/);
  const iName = column(head, /^(recipient|ship ?to)? ?name$/, /recipient/, /name/);
  const iZip = column(head, /zip|postal/);
  const byNumber = new Map(orders.map((o) => [norm(o.number), o]));
  const known = new Map(carriers.map((c) => [c.name.toLowerCase(), c.name]));
  const matches = [];
  const unmatched = [];
  const used = new Set();
  for (const r of rows.slice(1)) {
    const tracking = String(r[iTrack] || '').trim();
    if (!tracking) continue;
    // 1. Any cell holding an order number (Order ID or a rubber stamp).
    let o = null;
    for (const c of r) {
      const hit = byNumber.get(norm(c));
      if (hit) { o = hit; break; }
    }
    // 2. Otherwise one order without tracking for that name and ZIP.
    if (!o && iName >= 0 && iZip >= 0) {
      const name = norm(r[iName]);
      const zip = String(r[iZip] || '').trim().slice(0, 5);
      const found = orders.filter((x) => !x.tracking?.number && norm(x.customer.name) === name && zipOf(x) === zip);
      if (found.length === 1) [o] = found;
    }
    if (!o || used.has(o.id)) {
      unmatched.push({ tracking, name: iName >= 0 ? r[iName] : '', zip: iZip >= 0 ? r[iZip] : '', reason: o ? 'The same order appears twice in the file.' : 'No order matched.' });
      continue;
    }
    used.add(o.id);
    const raw = iCarrier >= 0 ? String(r[iCarrier] || '').trim() : '';
    const named = known.get(raw.toLowerCase()) || [...known.values()].find((k) => raw.toLowerCase().includes(k.toLowerCase()));
    const carrier = named || guessCarrier(tracking) || raw;
    matches.push({
      orderId: o.id, number: o.number, name: o.customer.name, status: o.status, tracking, carrier,
      already: o.tracking?.number === tracking, replaces: o.tracking?.number && o.tracking.number !== tracking ? o.tracking.number : '',
    });
  }
  return { matches, unmatched };
}

module.exports = { parseCsv, preview, guessCarrier };
