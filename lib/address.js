'use strict';

// Shipping addresses in parts (street, city, state, ZIP, country), so they
// can go to Pirate Ship or another label service without retyping.

const US_STATES = {
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut', DE: 'Delaware',
  DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois', IN: 'Indiana', IA: 'Iowa',
  KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland', MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota',
  MS: 'Mississippi', MO: 'Missouri', MT: 'Montana', NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey',
  NM: 'New Mexico', NY: 'New York', NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon',
  PA: 'Pennsylvania', RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
  PR: 'Puerto Rico', GU: 'Guam', VI: 'U.S. Virgin Islands', AS: 'American Samoa', MP: 'Northern Mariana Islands',
  AA: 'Armed Forces Americas', AE: 'Armed Forces Europe', AP: 'Armed Forces Pacific',
};
const BY_NAME = Object.fromEntries(Object.entries(US_STATES).map(([k, v]) => [v.toUpperCase(), k]));

const isUS = (country) => /^(US|USA|U\.S\.A?\.?|UNITED STATES( OF AMERICA)?)$/i.test(String(country || '').trim() || 'US');
const countryCode = (country) => (isUS(country) ? 'US' : String(country || '').trim());

function stateCode(state) {
  const t = String(state || '').trim().replace(/\.$/, '').toUpperCase();
  return US_STATES[t] ? t : BY_NAME[t] || '';
}

function clean(raw = {}) {
  const t = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  const p = { line1: t(raw.line1, 200), line2: t(raw.line2, 200), city: t(raw.city, 100), state: t(raw.state, 100), zip: t(raw.zip, 20), country: t(raw.country, 60) || 'United States' };
  if (isUS(p.country)) {
    p.country = 'United States';
    p.state = stateCode(p.state) || p.state;
  }
  return p;
}

// What is missing or wrong, for the customer to fix; '' when it's fine.
function problem(p) {
  if (!p.line1) return 'Enter your street address.';
  if (!p.city) return 'Enter your city.';
  if (isUS(p.country)) {
    if (!US_STATES[p.state]) return 'Choose your state.';
    if (!/^\d{5}(-\d{4})?$/.test(p.zip)) return 'Enter a 5-digit ZIP code.';
  } else if (!p.zip && !p.state) return 'Enter your postal code.';
  return '';
}

function format(p) {
  const last = [p.city, [p.state, p.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return [p.line1, p.line2, last, isUS(p.country) ? '' : p.country].filter(Boolean).join('\n');
}

// Best guess at the parts of an address typed as one block (older orders).
// ok is false when it couldn't be split, so the whole text goes on line 1.
function parse(text) {
  const lines = String(text || '').split(/\r?\n|;/).map((l) => l.trim()).filter(Boolean);
  let country = 'United States';
  if (lines.length > 1 && /^(US|USA|United States( of America)?)$/i.test(lines[lines.length - 1])) lines.pop();
  // "City, ST 12345" on its own line, or at the end of a single line.
  const tail = /^(?:(.*?),\s*)?([A-Za-z .]+?),?\s+([A-Za-z]{2}|[A-Za-z .]+?)\.?\s+(\d{5}(?:-\d{4})?)$/;
  const last = lines[lines.length - 1] || '';
  const m = last.match(tail);
  if (m && stateCode(m[3])) {
    const before = lines.slice(0, -1);
    if (m[1]) before.push(m[1]);
    if (before.length) {
      return { ok: true, parts: { line1: before[0], line2: before.slice(1).join(', '), city: m[2].trim(), state: stateCode(m[3]), zip: m[4], country } };
    }
  }
  return { ok: false, parts: { line1: lines.join(', '), line2: '', city: '', state: '', zip: '', country } };
}

module.exports = { US_STATES, clean, problem, format, parse, isUS, countryCode, stateCode };
