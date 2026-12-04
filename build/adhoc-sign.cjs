// The app is not signed with an Apple developer certificate. Apple-silicon Macs refuse to run
// completely unsigned apps, so give the packaged app a local ("ad-hoc") signature instead.
const { execFileSync } = require('node:child_process');
const path = require('node:path');

exports.default = async function (context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
};
