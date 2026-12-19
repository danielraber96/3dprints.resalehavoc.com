'use strict';

// Runs the site and keeps it up to date with GitHub.
//
// - Starts server.js and restarts it if it stops unexpectedly.
// - Every few minutes, checks the GitHub branch for new commits. When there
//   are some, it pulls them (fast-forward only), installs packages if they
//   changed, and restarts the site.
// - If a new version crashes straight away, it goes back to the version that
//   worked and skips the broken one until a newer commit arrives.
//
// Usage: npm run autoupdate   (npm run install-service runs it in the background)
// Settings (environment variables):
//   UPDATE_INTERVAL_MINUTES  how often to check GitHub (default 2)
//   UPDATE_BRANCH            branch to follow (default main)

const { spawn, spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const INTERVAL_MS = Math.max(0.25, Number(process.env.UPDATE_INTERVAL_MINUTES) || 2) * 60000;
const BRANCH = process.env.UPDATE_BRANCH || 'main';
const NODE = process.execPath;
const NPM = fs.existsSync(path.join(path.dirname(NODE), 'npm')) ? path.join(path.dirname(NODE), 'npm') : 'npm';
const STARTUP_GRACE_MS = 15000; // a version that dies sooner than this counts as broken

const log = (...a) => console.log(new Date().toISOString(), '[autoupdate]', ...a);

function git(...args) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${(r.stderr || r.stdout || '').trim()}`);
  return r.stdout.trim();
}

function npmInstall() {
  log('package list changed, running npm install');
  const r = spawnSync(NPM, ['install', '--omit=dev', '--no-audit', '--no-fund'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PATH: `${path.dirname(NODE)}:${process.env.PATH}` } });
  if (r.status !== 0) throw new Error(`npm install failed: ${(r.stderr || '').trim().slice(-500)}`);
}

// ---------- the site process ----------

let child = null;
let startedAt = 0;
let stopping = false;
let crashes = 0;
let onEarlyExit = null; // set while a fresh update is being tried

function startSite() {
  startedAt = Date.now();
  child = spawn(NODE, ['server.js'], { cwd: ROOT, stdio: 'inherit', env: process.env });
  child.on('exit', (code, signal) => {
    child = null;
    if (stopping) return;
    const early = Date.now() - startedAt < STARTUP_GRACE_MS;
    log(`site stopped (code ${code}${signal ? `, signal ${signal}` : ''})`);
    if (early && onEarlyExit) {
      const handler = onEarlyExit;
      onEarlyExit = null;
      handler();
      return;
    }
    crashes = early ? crashes + 1 : 0;
    const wait = Math.min(60000, 1000 * 2 ** Math.min(crashes, 6));
    log(`restarting in ${Math.round(wait / 1000)}s`);
    setTimeout(() => { if (!child && !stopping) startSite(); }, wait);
  });
}

function stopSite() {
  return new Promise((resolve) => {
    if (!child) return resolve();
    stopping = true;
    const c = child;
    const timer = setTimeout(() => c.kill('SIGKILL'), 10000);
    c.once('exit', () => {
      clearTimeout(timer);
      stopping = false;
      resolve();
    });
    c.kill('SIGTERM');
  });
}

// ---------- updates ----------

let skipCommit = null; // a commit that crashed on start; ignored until a newer one arrives
let busy = false;

async function checkForUpdate() {
  if (busy) return;
  busy = true;
  try {
    git('fetch', '--quiet', 'origin', BRANCH);
    const local = git('rev-parse', 'HEAD');
    const remote = git('rev-parse', `origin/${BRANCH}`);
    if (local === remote || remote === skipCommit) return;
    if (spawnSync('git', ['merge-base', '--is-ancestor', local, remote], { cwd: ROOT }).status !== 0) {
      log(`this copy has commits that are not on GitHub, so updates are paused. Run "git status" in ${ROOT} to look.`);
      return;
    }
    if (git('status', '--porcelain', '--untracked-files=no')) {
      log('files in the site folder were edited by hand, so updates are paused. Undo those edits (git checkout .) to resume.');
      return;
    }

    const changed = git('diff', '--name-only', local, remote).split('\n');
    log(`updating ${local.slice(0, 7)} -> ${remote.slice(0, 7)}: ${git('log', '--format=%s', '-1', remote)}`);
    git('merge', '--ff-only', '--quiet', remote);
    if (changed.some((f) => f === 'package.json' || f === 'package-lock.json')) npmInstall();

    await stopSite();
    onEarlyExit = () => rollBack(local, remote, changed);
    startSite();
    setTimeout(() => { onEarlyExit = null; }, STARTUP_GRACE_MS);
    log('update installed, site restarted');
  } catch (e) {
    log('update check failed:', e.message.split('\n')[0]);
  } finally {
    busy = false;
  }
}

function rollBack(good, bad, changed) {
  log(`version ${bad.slice(0, 7)} crashed on start. Going back to ${good.slice(0, 7)}.`);
  skipCommit = bad;
  try {
    git('reset', '--hard', '--quiet', good);
    if (changed.some((f) => f === 'package.json' || f === 'package-lock.json')) npmInstall();
  } catch (e) {
    log('rollback failed:', e.message);
  }
  startSite();
}

// ---------- start ----------

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    log('shutting down');
    await stopSite();
    process.exit(0);
  });
}

try {
  log(`running version ${git('rev-parse', '--short', 'HEAD')}, checking GitHub every ${INTERVAL_MS / 60000} min`);
} catch (e) {
  log('this folder is not a git clone, so automatic updates are off:', e.message);
}
startSite();
setTimeout(checkForUpdate, 5000);
setInterval(checkForUpdate, INTERVAL_MS);
