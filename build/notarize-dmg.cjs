// Signs the Mac installer (.dmg) with the Developer ID certificate, has Apple notarize it and
// staples the approval to the file, so the download itself opens without a security warning.
// electron-builder has already signed and notarized the app inside it.
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const identity = process.env.NEO_SIGN_IDENTITY || 'Developer ID Application: Fendy Lieanata (7SSX6S83U8)';
const { notarize, staple } = require('./notary.cjs');
const { version } = require('../package.json');
const dir = path.join(__dirname, '..', 'release');
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit' });

const name = `Neo-Toolkit-${version}-arm64.dmg`;
const dmg = path.join(dir, name);
if (!fs.existsSync(dmg)) throw new Error(`${name} not found in release/`);

(async () => {
  console.log(`\nSigning and notarizing ${name}`);
  run('codesign', ['--force', '--timestamp', '--sign', identity, dmg]);
  await notarize(dmg);
  await staple(dmg);
  run('spctl', ['-a', '-vv', '-t', 'open', '--context', 'context:primary-signature', dmg]);

  // Signing changed the file, so correct its size and checksum in the update feed and drop its stale block map.
  fs.rmSync(dmg + '.blockmap', { force: true });
  const feed = path.join(dir, 'latest-mac.yml');
  const lines = fs.readFileSync(feed, 'utf8').split('\n');
  const at = lines.findIndex((l) => l.includes(`url: ${name}`));
  if (at < 0) throw new Error(`${name} is not listed in latest-mac.yml`);
  lines[at + 1] = `    sha512: ${crypto.createHash('sha512').update(fs.readFileSync(dmg)).digest('base64')}`;
  lines[at + 2] = `    size: ${fs.statSync(dmg).size}`;
  fs.writeFileSync(feed, lines.join('\n'));
})().catch((e) => { console.error(e.message); process.exit(1); });
