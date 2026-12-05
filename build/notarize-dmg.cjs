// Signs the Mac installer (.dmg) with the Developer ID certificate, has Apple notarize it and
// staples the approval to the file, so the download itself opens without a security warning.
// electron-builder has already signed and notarized the app inside it.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const identity = process.env.NEO_SIGN_IDENTITY || 'Developer ID Application: Fendy Lieanata (7SSX6S83U8)';
const profile = process.env.APPLE_KEYCHAIN_PROFILE || 'neo-notary';
const dir = path.join(__dirname, '..', 'release');
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit' });

const dmgs = fs.readdirSync(dir).filter((f) => f.endsWith('.dmg'));
if (!dmgs.length) throw new Error('No .dmg found in release/');
for (const name of dmgs) {
  const dmg = path.join(dir, name);
  console.log(`\nSigning and notarizing ${name}`);
  run('codesign', ['--force', '--timestamp', '--sign', identity, dmg]);
  run('xcrun', ['notarytool', 'submit', dmg, '--keychain-profile', profile, '--wait']);
  run('xcrun', ['stapler', 'staple', dmg]);
  run('spctl', ['-a', '-vv', '-t', 'open', '--context', 'context:primary-signature', dmg]);
}
