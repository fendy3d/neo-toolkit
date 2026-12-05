// Used when the build has no Apple developer certificate (mac.identity is null, as on GitHub).
// The app is then not signed with an Apple developer certificate. Apple-silicon Macs refuse to run
// completely unsigned apps, so give the packaged app a local ("ad-hoc") signature instead.
const { execFileSync } = require('node:child_process');
const path = require('node:path');

exports.default = async function (context) {
  if (context.electronPlatformName !== 'darwin') return;
  if (context.packager.platformSpecificBuildOptions.identity !== null) return; // a real certificate signs it
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
};
