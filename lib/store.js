'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DEFAULT_SETTINGS } = require('./defaults');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const MEDIA_DIR = path.join(DATA_DIR, 'media');
const MODEL_DIR = path.join(DATA_DIR, 'product-models'); // private: never served directly
const KEYCHAIN_DIR = path.join(DATA_DIR, 'keychains'); // generated STL files per order

for (const dir of [DATA_DIR, UPLOAD_DIR, MEDIA_DIR, MODEL_DIR, KEYCHAIN_DIR]) fs.mkdirSync(dir, { recursive: true });

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// Saved values win; keys that only exist in the defaults (added in a later
// version of the site) are filled in. Arrays are taken whole from the saved copy.
function mergeDefaults(defaults, saved) {
  if (!isPlainObject(defaults)) return saved === undefined ? defaults : saved;
  const out = {};
  const src = isPlainObject(saved) ? saved : {};
  for (const key of Object.keys(defaults)) {
    out[key] = key in src ? mergeDefaults(defaults[key], src[key]) : structuredClone(defaults[key]);
  }
  return out;
}

const EMPTY_DB = () => ({
  settings: structuredClone(DEFAULT_SETTINGS),
  admins: [],
  sessionSecret: crypto.randomBytes(32).toString('hex'),
  products: [],
  orders: [],
  uploads: {},
  quoteRequests: [],
  reviews: [],
  giftCards: [],
  customers: [],
  cartReminders: [],
  subscribers: [],
  emailOptOuts: [],
  orderCounter: 1000,
});

let db;

function load() {
  if (fs.existsSync(DB_FILE)) {
    const raw = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    db = { ...EMPTY_DB(), ...raw };
    db.settings = mergeDefaults(DEFAULT_SETTINGS, raw.settings);
    // Phone alerts need a private topic name; make one the first time.
    if (!db.settings.phoneAlerts.topic) { db.settings.phoneAlerts.topic = require('./alerts').newTopic(); save(); }
    // Earlier versions used older default palettes. If those colors were never
    // changed, move to the current studio default look.
    const ap = db.settings.appearance;
    const isOldDark = ap.backgroundColor === '#0f1115' && ap.surfaceColor === '#181b22' && ap.textColor === '#e9ecf1';
    const isOldCream = ap.backgroundColor === '#fff8f1' && ap.surfaceColor === '#ffffff' && ap.textColor === '#2b2522' && ap.primaryColor === '#e0562b';
    if (isOldDark || isOldCream) {
      const d = DEFAULT_SETTINGS.appearance;
      for (const k of ['primaryColor', 'accentColor', 'backgroundColor', 'surfaceColor', 'textColor', 'mutedTextColor', 'fontFamily', 'borderRadiusPx']) {
        ap[k] = d[k];
      }
      if (ap.heroSubtitle === 'Shop our ready-made prints or upload your own model for an instant quote.') ap.heroSubtitle = d.heroSubtitle;
      if (ap.footerText === 'Printed with care.') ap.footerText = d.footerText;
      if (db.settings.announcement.backgroundColor === '#1f8bff' || db.settings.announcement.backgroundColor === '#1f8a7d') {
        db.settings.announcement.backgroundColor = DEFAULT_SETTINGS.announcement.backgroundColor;
      }
      save();
    }
    // Keychain sizes used to be set by letter height; they are now overall
    // sizes. Keep each size's name, price and default, and give it the
    // average overall size (or one in proportion to its old letter height).
    const ks = db.settings.keychains.sizes;
    if (Array.isArray(ks) && ks.some((z) => z && !('lengthMm' in z))) {
      db.settings.keychains.sizes = ks.map((z) => {
        if ('lengthMm' in z) return z;
        const std = DEFAULT_SETTINGS.keychains.sizes.find((x) => x.id === z.id);
        const lh = Number(z.letterHeightMm) || 10;
        return {
          id: z.id, name: z.name, extraPrice: z.extraPrice ?? 0, isDefault: Boolean(z.isDefault),
          lengthMm: std ? std.lengthMm : Math.round(lh * 6), heightMm: std ? std.heightMm : Math.round(lh * 2),
        };
      });
      // The custom price per extra mm used to be per mm of letter height;
      // it is now per mm of length (about 4 times as many mm).
      const kc = db.settings.keychains;
      const old = Number(raw.settings?.keychains?.customPricePerExtraMm);
      if (Number.isFinite(old)) kc.customPricePerExtraMm = old === 0.4 ? DEFAULT_SETTINGS.keychains.customPricePerExtraMm : Math.round((old / 4) * 100) / 100;
      save();
    }
    // Texts still set to an earlier default move to the current default.
    const OLD_TEXTS = {
      legal: {
        termsText: 'All custom prints are made to order. Because each item is unique, custom orders cannot be returned unless they arrive damaged or defective.',
        privacyText: 'We only use your details to fulfil your order. Uploaded files are kept private and are never shared.',
        returnPolicyText: 'Store items can be returned within 14 days in original condition.',
      },
      keychains: { intro: 'Type a name, a word or initials and watch your keychain take shape in 3D. Pick a font, a shape and two colors.' },
    };
    let changed = false;
    for (const [section, texts] of Object.entries(OLD_TEXTS)) {
      for (const [key, old] of Object.entries(texts)) {
        if (db.settings[section][key] === old) {
          db.settings[section][key] = DEFAULT_SETTINGS[section][key];
          changed = true;
        }
      }
    }
    if (changed) save();
    // Earlier versions had a single admin; turn it into the first user.
    if (raw.admin) {
      if (!raw.admins || !raw.admins.length) {
        db.admins = [{ id: newId(8), createdAt: new Date().toISOString(), ...raw.admin }];
      }
      delete db.admin;
      save();
    }
  } else {
    db = EMPTY_DB();
    db.settings.phoneAlerts.topic = require('./alerts').newTopic();
    save();
  }
  return db;
}

function save() {
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DB_FILE);
}

function get() {
  return db || load();
}

function newId(bytes = 12) {
  return crypto.randomBytes(bytes).toString('hex');
}

module.exports = { load, save, get, newId, mergeDefaults, DATA_DIR, UPLOAD_DIR, MEDIA_DIR, MODEL_DIR, KEYCHAIN_DIR };
