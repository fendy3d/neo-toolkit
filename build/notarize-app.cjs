// afterSign hook: once the Mac app is signed with the Developer ID certificate, have Apple notarize it
// and staple the approval to it, before the installer and the update zip are made from it.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { notarize, staple } = require('./notary.cjs');

exports.default = async function (context) {
  if (context.electronPlatformName !== 'darwin') return;
  if (context.packager.platformSpecificBuildOptions.identity === null || process.env.NEO_SKIP_NOTARIZE) return; // unsigned or test build
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  const zip = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'neo-notary-')), 'app.zip');
  console.log('Notarizing the app');
  execFileSync('ditto', ['-c', '-k', '--keepParent', app, zip]);
  try { await notarize(zip); } finally { fs.rmSync(path.dirname(zip), { recursive: true, force: true }); }
  await staple(app);
};
