// Publishes the signed Mac build in release/ to the GitHub release for this version (tag vX.Y.Z).
// Creating the release also creates the tag, which starts the GitHub Action that adds the Windows installer.
// Installed apps find the new version through latest-mac.yml (Mac) and latest.yml (Windows) on that release.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { version } = require('../package.json');
const tag = `v${version}`;
const dir = path.join(__dirname, '..', 'release');
const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' }).trim();

if (sh('git', ['status', '--porcelain'])) throw new Error('Commit your changes first: the release is built from the last commit.');
const head = sh('git', ['rev-parse', 'HEAD']);
sh('git', ['fetch', 'origin', 'main']);
if (sh('git', ['rev-parse', 'origin/main']) !== head) throw new Error('Push main first: GitHub builds the Windows installer from the pushed commit.');

const files = [`Neo-Toolkit-${version}-arm64.dmg`, `Neo-Toolkit-${version}-arm64.zip`, `Neo-Toolkit-${version}-arm64.zip.blockmap`, 'latest-mac.yml'].map((f) => path.join(dir, f));
for (const f of files) if (!fs.existsSync(f)) throw new Error(`Missing ${path.basename(f)}. Run npm run dist:mac:signed first.`);
if (!fs.readFileSync(files[3], 'utf8').startsWith(`version: ${version}\n`)) throw new Error('latest-mac.yml is for a different version. Rebuild.');

// Upload into a hidden draft, one file at a time with retries, and publish only when every file is there.
// (Uploading everything in one "gh release create" call has failed more than once on a retried upload.)
let exists = true;
try { sh('gh', ['release', 'view', tag]); } catch { exists = false; }
if (!exists) sh('gh', ['release', 'create', tag, '--draft', '--target', head, '--title', `Neo Toolkit ${version}`, '--notes', process.env.NEO_NOTES || `Version ${version}`]);
for (const file of files) {
  for (let attempt = 1; ; attempt++) {
    console.log(`Uploading ${path.basename(file)}`);
    try { execFileSync('gh', ['release', 'upload', tag, file, '--clobber'], { stdio: 'inherit' }); break; } catch (e) {
      if (attempt >= 4) throw new Error(`Could not upload ${path.basename(file)}. The release is still a draft; run "node build/release-mac.cjs" again.`);
      console.log('  upload failed, trying again…');
    }
  }
}
sh('gh', ['release', 'edit', tag, '--draft=false', '--latest']);
console.log(`\nPublished ${tag}. The Windows installer is added by the "Build installers" action in a few minutes.`);
