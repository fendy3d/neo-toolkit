// Sends a file to Apple for notarization and waits for the verdict. Apple's service often drops a
// request, so every step is retried rather than failing the whole build.
const { execFileSync } = require('node:child_process');

const profile = process.env.APPLE_KEYCHAIN_PROFILE || 'neo-notary';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tool = (args) => JSON.parse(execFileSync('xcrun', ['notarytool', ...args, '--keychain-profile', profile, '--output-format', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));

async function retry(what, fn, tries) {
  for (let i = 1; ; i++) {
    try { return fn(); } catch (e) {
      if (i >= tries) throw new Error(`${what} failed ${tries} times: ${String(e.stderr || e.message).slice(0, 300)}`);
      console.log(`  ${what} did not get through (try ${i}), retrying…`);
      await sleep(15000);
    }
  }
}

exports.notarize = async function (file) {
  const { id } = await retry('Upload to Apple', () => tool(['submit', file, '--no-wait']), 4);
  console.log(`  notarization ${id} submitted, waiting for Apple`);
  const until = Date.now() + 45 * 60 * 1000;
  while (Date.now() < until) {
    await sleep(20000);
    let status;
    try { status = tool(['info', id]).status; } catch { continue; } // a dropped status request is not a verdict
    if (status === 'Accepted') return console.log('  notarization accepted');
    if (status !== 'In Progress') throw new Error(`Apple rejected the notarization (${status}). Details: xcrun notarytool log ${id} --keychain-profile ${profile}`);
  }
  throw new Error(`Apple did not answer within 45 minutes (submission ${id}).`);
};

exports.staple = async (file) => retry('Stapling', () => execFileSync('xcrun', ['stapler', 'staple', file], { stdio: 'inherit' }), 4);
