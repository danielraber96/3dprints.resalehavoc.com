'use strict';

// Version stamps for the site's own scripts and styles.
//
// Pages ask for /js/common.js?v=<version>, where the version changes with
// the files' contents. After an update, browsers fetch the new files instead
// of mixing a new page with an old script (Cloudflare tells browsers to keep
// files for hours unless told otherwise, which left pages blank).
// Stamped files can then be cached for a year.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PUBLIC = path.join(__dirname, '..', 'public');
const ASSET = /^\/(?:js|css|admin)\/[\w.-]+\.(?:js|css)$/;
// "/js/x.js", '/css/y.css', (/admin/z.js) in HTML, imports and CSS.
const REF = /(["'(])(\/(?:js|css|admin)\/[\w.-]+\.(?:js|css))(?:\?v=\w+)?(["')])/g;

function listFiles() {
  const out = [];
  for (const dir of ['js', 'css', 'admin']) {
    const full = path.join(PUBLIC, dir);
    if (!fs.existsSync(full)) continue;
    for (const f of fs.readdirSync(full).sort()) if (/\.(js|css)$/.test(f)) out.push(path.join(full, f));
  }
  return out;
}

let version = null;
function getVersion() {
  if (!version || process.env.NODE_ENV === 'development') {
    const h = crypto.createHash('sha256');
    for (const f of listFiles()) h.update(f).update(fs.readFileSync(f));
    version = h.digest('hex').slice(0, 10);
  }
  return version;
}

const stamp = (text) => {
  const v = getVersion();
  return text.replace(REF, (m, a, url, b) => `${a}${url}?v=${v}${b}`);
};

// Serves /js, /css and /admin scripts and styles with their own imports stamped.
function middleware() {
  return (req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !ASSET.test(req.path)) return next();
    const file = path.join(PUBLIC, req.path);
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file)) return next();
    const body = stamp(fs.readFileSync(file, 'utf8'));
    res.type(file.endsWith('.css') ? 'css' : 'application/javascript');
    // The right version can be kept for a year; anything else is checked each time.
    res.set('Cache-Control', req.query.v === getVersion() ? 'public, max-age=31536000, immutable' : 'no-cache');
    res.send(body);
  };
}

// Sends a page from public/ with its references stamped.
function sendPage(res, file, status = 200) {
  res.status(status).type('html').set('Cache-Control', 'no-cache').send(stamp(fs.readFileSync(path.join(PUBLIC, file), 'utf8')));
}

module.exports = { stamp, middleware, sendPage, getVersion };
