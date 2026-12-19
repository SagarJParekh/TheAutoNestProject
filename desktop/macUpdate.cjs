/**
 * Updates on macOS without an Apple developer certificate.
 *
 * The usual updater only installs updates of a signed app. This one does the same
 * job by hand: it reads the description of the newest release, downloads the app
 * (a zip) for this Mac's chip, checks it against the checksum published with the
 * release, unpacks it, and swaps it for the installed app when the app closes.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const BASE = 'https://github.com/SagarJParekh/TheAutoNestProject/releases/latest/download/';

/** Is version a ("1.2.10") newer than b? */
function newer(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}

/** The version and files listed in latest-mac.yml. */
function parseLatest(text) {
  const version = (/^version:\s*['"]?([\w.-]+)/m.exec(text) || [])[1] || null;
  const files = [];
  const re = /-\s+url:\s*(\S+)\s*\n\s+sha512:\s*(\S+)/g;
  for (let m; (m = re.exec(text)); ) files.push({ url: m[1], sha512: m[2] });
  return { version, files };
}

/** The zip of the app for this chip ('arm64' or 'x64'). */
function pickZip(files, arch) {
  return files.find((f) => f.url.endsWith('.zip') && f.url.includes(`-${arch}.`)) || null;
}

/** The installed .app folder, or null when it cannot be replaced where it is. */
function installedApp(execPath) {
  const app = path.resolve(execPath, '..', '..', '..');
  if (!app.endsWith('.app')) return null;
  // opened straight from the disk image, or from the hidden copy macOS runs a
  // freshly downloaded app from: nothing permanent to update there
  if (app.startsWith('/Volumes/') || app.includes('/AppTranslocation/')) return null;
  try {
    fs.accessSync(path.dirname(app), fs.constants.W_OK);
    fs.accessSync(app, fs.constants.W_OK);
  } catch {
    return null;
  }
  return app;
}

const run = (cmd, args) => new Promise((resolve, reject) => execFile(cmd, args, (e) => (e ? reject(e) : resolve())));

/**
 * Look for a newer release and get it ready. Returns null when there is nothing
 * newer (or no connection), else { version, install(reopen) }.
 * `fetchFn` is Electron's net.fetch.
 */
async function prepareUpdate({ fetchFn, currentVersion, arch, execPath, workDir }) {
  const res = await fetchFn(`${BASE}latest-mac.yml?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) return null;
  const { version, files } = parseLatest(await res.text());
  if (!version || !newer(version, currentVersion)) return null;
  const app = installedApp(execPath);
  if (!app) return { version, install: null };
  const zip = pickZip(files, arch);
  if (!zip) return null;

  const dir = path.join(workDir, `update-${version}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const zipPath = path.join(dir, 'app.zip');
  const dl = await fetchFn(BASE.replace('/latest/download/', `/download/v${version}/`) + zip.url);
  if (!dl.ok || !dl.body) return null;
  const hash = crypto.createHash('sha512');
  await pipeline(
    Readable.fromWeb(dl.body),
    async function* (src) {
      for await (const chunk of src) {
        hash.update(chunk);
        yield chunk;
      }
    },
    fs.createWriteStream(zipPath),
  );
  // only the file the release itself describes is ever installed
  if (hash.digest('base64') !== zip.sha512) {
    fs.rmSync(dir, { recursive: true, force: true });
    return null;
  }
  const out = path.join(dir, 'unpacked');
  await run('/usr/bin/ditto', ['-x', '-k', zipPath, out]);
  fs.rmSync(zipPath, { force: true });
  const name = fs.readdirSync(out).find((n) => n.endsWith('.app'));
  if (!name) return null;
  const fresh = path.join(out, name);

  return {
    version,
    /** Swap the apps once this one has closed; `reopen` starts the new one. */
    install(reopen) {
      const script = path.join(dir, 'swap.sh');
      fs.writeFileSync(
        script,
        [
          '#!/bin/sh',
          'PID="$1"; NEW="$2"; APP="$3"; REOPEN="$4"; DIR="$5"',
          'while kill -0 "$PID" 2>/dev/null; do sleep 0.3; done',
          'BAK="$APP.previous"',
          'rm -rf "$BAK"',
          'mv "$APP" "$BAK" || exit 1',
          // if the new copy cannot be put in place, the old one goes back
          'if /usr/bin/ditto "$NEW" "$APP"; then',
          '  /usr/bin/xattr -cr "$APP" 2>/dev/null',
          '  rm -rf "$BAK"',
          'else',
          '  rm -rf "$APP"; mv "$BAK" "$APP"',
          'fi',
          '[ "$REOPEN" = "1" ] && /usr/bin/open "$APP"',
          'rm -rf "$DIR"',
        ].join('\n') + '\n',
        { mode: 0o755 },
      );
      spawn('/bin/sh', [script, String(process.pid), fresh, app, reopen ? '1' : '0', dir], { detached: true, stdio: 'ignore', cwd: os.tmpdir() }).unref();
    },
  };
}

module.exports = { newer, parseLatest, pickZip, installedApp, prepareUpdate };
