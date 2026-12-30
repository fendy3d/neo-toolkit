// A photo must show what was under the camera when it was snapped, not what came later.
// The simulated camera has the scanner's full size and shows a book whose two corner marks count the seconds.
// Run: npm run build && node test/scan-moment.mjs
import { _electron as electron } from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import sharp from 'sharp';
import ffmpeg from 'ffmpeg-static';

const root = path.join(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-moment-'));
const T = (n) => path.join(tmp, n);

const W = 4160, H = 3120, FPS = 10;
const lines = (x) => Array.from({ length: 22 }, (_, i) => `<rect x="${x}" y="${600 + i * 90}" width="${1200 - (i % 3) * 120}" height="30" fill="#222"/>`).join('');
const GREYS = [30, 90, 150, 210], SECONDS = 16; // two marks of four greys count 16 seconds before they repeat
for (let n = 0; n < SECONDS; n++) {
  const [a, b] = [GREYS[n >> 2], GREYS[n & 3]];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect width="${W}" height="${H}" fill="#3a332c"/>
    <rect x="380" y="360" width="3400" height="2400" fill="#f7f5ef"/><rect x="2050" y="360" width="60" height="2400" fill="#b9b3a6"/>${lines(600)}${lines(2300)}
    <rect x="600" y="420" width="140" height="140" fill="rgb(${a},${a},${a})"/><rect x="800" y="420" width="140" height="140" fill="rgb(${b},${b},${b})"/></svg>`;
  const jpg = await sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer();
  for (let f = 0; f < FPS; f++) fs.writeFileSync(T(`f${String(n * FPS + f).padStart(3, '0')}.jpg`), jpg);
}
const made = spawnSync(ffmpeg, ['-y', '-framerate', String(FPS), '-i', T('f%03d.jpg'), '-c:v', 'copy', '-f', 'mjpeg', T('camera.mjpeg')]);
assert.equal(made.status, 0, String(made.stderr));

const args = ['--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${T('camera.mjpeg')}`];
const exe = process.env.NEO_EXE;
const env = { ...process.env, NEO_USER_DATA: T('data') };
const app = await electron.launch(exe ? { executablePath: exe, args, env } : { args: [root, ...args], env });
const win = await app.firstWindow();
win.setDefaultTimeout(30_000);
await win.locator('.nav-item', { hasText: 'Scan to PDF' }).click();
await win.getByRole('button', { name: 'New book scan' }).click();
const until = async (what, ok) => {
  for (const end = Date.now() + 60_000; !(await ok()); ) {
    if (Date.now() > end) throw new Error('Timed out: ' + what);
    await new Promise((r) => setTimeout(r, 50));
  }
};
await until('camera picture', () => win.getByRole('button', { name: 'Take photo (Space)' }).isEnabled());
// this test is about the pages inside
for (const c of ['front', 'back']) await win.getByRole('button', { name: `Skip the ${c} cover` }).click();

// A real scanner answers a request for a still photo only after a few seconds.
await win.evaluate(() => {
  const real = ImageCapture.prototype.takePhoto;
  ImageCapture.prototype.takePhoto = async function (...a) { await new Promise((r) => setTimeout(r, 2500)); return real.apply(this, a); };
  window.busy = [];
  new PerformanceObserver((l) => window.busy.push(...l.getEntries().map((e) => Math.round(e.duration)))).observe({ type: 'longtask' });
  // what is on screen, frame by frame, and when each key was pressed
  window.frames = [];
  window.keys = [];
  window.lag = [];
  const v = document.querySelector('.scan-root video');
  const x = Object.assign(document.createElement('canvas'), { width: 2, height: 1 }).getContext('2d', { willReadFrequently: true });
  const read = () => {
    x.drawImage(v, 650, 470, 40, 40, 0, 0, 1, 1);
    x.drawImage(v, 850, 470, 40, 40, 1, 0, 1, 1);
    const d = x.getImageData(0, 0, 2, 1).data;
    return [d[0], d[4]];
  };
  const look = () => {
    window.frames.push([performance.now(), ...read()]);
    v.requestVideoFrameCallback(look);
  };
  look();
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'Space') return;
    window.keys.push([e.timeStamp, ...read()]); // read again right after the app took its photo
    window.lag.push(Math.round(performance.now() - e.timeStamp));
  }, true);
});

const id = fs.readdirSync(T('data/scans'))[0];
const doc = () => JSON.parse(fs.readFileSync(T(`data/scans/${id}/draft.json`), 'utf8')).doc;
const gaps = [0, 700, 1300, 300, 900, 1100];
const t0 = Date.now();
for (const gap of gaps) { await win.waitForTimeout(gap); await win.keyboard.press('Space'); }
await until('all pages', () => { try { const p = doc().pages; return p.length === gaps.length * 2 && p.every((x) => x.w); } catch { return false; } });
console.log(`· ${gaps.length} spreads finished in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

const { frames, keys, lag, busy } = await win.evaluate(() => ({ frames: window.frames, keys: window.keys, lag: window.lag, busy: window.busy }));
const digit = (grey) => { const d = GREYS.map((g) => Math.abs(g - grey)); return d.indexOf(Math.min(...d)); };
const second = (a, b) => digit(a) * 4 + digit(b);
// the second on screen when the key was pressed, and just after the app took its photo
const seen = keys.map(([k, a, b]) => [second(...frames.findLast(([t]) => t <= k).slice(1)), second(a, b)]);
const taken = [];
for (const shotId of [...new Set(doc().pages.map((p) => p.shotId))]) {
  const file = T(`data/scans/${id}/shots/${shotId}.jpg`);
  const { width, height } = await sharp(file).metadata();
  assert.deepEqual([width, height], [W, H], 'full size');
  const grey = async (left) => (await sharp(await sharp(file).extract({ left, top: 470, width: 40, height: 40 }).greyscale().png().toBuffer()).stats()).channels[0].mean;
  taken.push(second(await grey(650), await grey(850)));
}
console.log('· second at the snap:', seen.map(([a, b]) => (a === b ? a : `${a}-${b}`)).join(' '));
console.log('· second in the photo:', taken.join(' '));
console.log('· key delay (ms):       ', lag.join(' '));
console.log('· longest busy moments (ms):', busy.sort((a, b) => b - a).slice(0, 8).join(' '));
await app.close();
fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
// The photo is of a moment between those two. (Between them a slow computer may be busy with the last page.)
const after = (from, to) => (to - from + SECONDS) % SECONDS;
seen.forEach(([a, b], i) => assert.ok(after(a, taken[i]) <= after(a, b), `photo ${i + 1} shows what was on screen`));
console.log('moment ok');
