// Drives the scanner in the real app with a simulated camera that looks at a drawn page.
// Run: npm run build && node test/scan-e2e.mjs [screenshot-folder]
import { _electron as electron } from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import sharp from 'sharp';
import ffmpeg from 'ffmpeg-static';
import * as mupdf from 'mupdf';

const root = path.join(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neo-scan-'));
const T = (n) => path.join(tmp, n);
const shots = process.argv[2];
if (shots) fs.mkdirSync(shots, { recursive: true });
const log = (...a) => console.log('·', ...a);

// ---------- what the camera sees ----------

const PAGE = { w: 900, h: 1200, angle: 4 };
const lines = (x, w) => Array.from({ length: 16 }, (_, i) => `<rect x="${x}" y="${150 + i * 60}" width="${w - (i % 3) * 60}" height="14" fill="#222"/>`).join('');
const desk = (inside) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1440"><rect width="1920" height="1440" fill="#3a332c"/>${inside}</svg>`);
// a black square in the top left corner shows which way up a page is
await sharp(desk(`<g transform="translate(960 720) rotate(${PAGE.angle}) translate(${-PAGE.w / 2} ${-PAGE.h / 2})"><rect width="${PAGE.w}" height="${PAGE.h}" fill="#f7f5ef"/><rect x="50" y="40" width="80" height="80" fill="#000"/>${lines(150, 600)}</g>`)).jpeg({ quality: 95 }).toFile(T('page.jpg'));
await sharp(desk(`<g transform="translate(160 170)"><rect width="1600" height="1100" fill="#f7f5ef"/><rect x="785" width="30" height="1100" fill="#b9b3a6"/>${lines(80, 600)}${lines(880, 600)}</g>`)).jpeg({ quality: 95 }).toFile(T('spread.jpg'));
const made = spawnSync(ffmpeg, ['-y', '-loop', '1', '-i', T('page.jpg'), '-t', '1', '-r', '10', '-q:v', '2', '-pix_fmt', 'yuvj420p', '-f', 'mjpeg', T('camera.mjpeg')]);
assert.equal(made.status, 0, String(made.stderr));

// ---------- the app ----------

const exe = process.env.NEO_EXE; // set to test a packaged build
const env = { ...process.env, NEO_USER_DATA: T('data') };
const args = ['--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${T('camera.mjpeg')}`];
const errors = [];
let app, win;
async function start() {
  app = await electron.launch(exe ? { executablePath: exe, args, env } : { args: [root, ...args], env });
  win = await app.firstWindow();
  win.setDefaultTimeout(20_000);
  win.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  win.on('pageerror', (e) => errors.push(String(e)));
  await win.locator('.nav-item', { hasText: 'Scan to PDF' }).click();
}
const shot = async (n) => { if (shots) await win.screenshot({ path: path.join(shots, n + '.png') }); };
const scan = () => win.locator('.scan-root');
const button = (name, exact = false) => scan().getByRole('button', { name, exact });
const pages = () => scan().locator('li[aria-label^="Page "]');
const drafts = () => { try { return fs.readdirSync(T('data/scans')); } catch { return []; } };
const saved = (id) => JSON.parse(fs.readFileSync(T(`data/scans/${id}/draft.json`), 'utf8'));
const until = async (what, ok, ms = 20_000) => {
  for (const end = Date.now() + ms; ; ) {
    if (await ok()) return;
    if (Date.now() > end) { await shot('failed'); throw new Error('Timed out: ' + what); }
    await new Promise((r) => setTimeout(r, 100));
  }
};
const live = () => until('camera picture', () => button('Take photo (Space)').isEnabled());
const count = (n) => until(`${n} pages`, async () => (await pages().count()) === n);
/** Every page has its finished picture, on screen and on disk. */
const rendered = (id, n) => until(`${n} finished pages`, async () => (await pages().locator('img').count()) === n && saved(id).doc.pages.length === n && saved(id).doc.pages.every((p) => p.w));
const files = (id, kind) => fs.readdirSync(T(`data/scans/${id}/${kind}`)).filter((f) => f.endsWith('.jpg')).length;
const closed = () => new Promise((r) => app.once('close', r));
const closeWindow = () => app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.close(); });

/** How dark (0-255) the middle of the box is, given in fractions of the page. */
async function level(img, x, y, w = 0.03) {
  const { width, height } = await sharp(img).metadata();
  const cut = await sharp(img).extract({ left: Math.round(x * width), top: Math.round(y * height), width: Math.round(w * width), height: Math.round(w * width) }).greyscale().png().toBuffer();
  const s = await sharp(cut).stats(); // stats() reads its input, not the crop
  return s.channels[0].mean;
}
const MARK = [(50 + 40) / PAGE.w - 0.015, (40 + 40) / PAGE.h - 0.012]; // the black square, upright

await start();
await shot('01-home');
assert.match(await scan().innerText(), /No drafts yet/);

// 1 one photo: the page is found, straightened and cut out
await button('New worksheet scan').click();
await live();
await win.waitForTimeout(1200); // the outline over the picture
await shot('02-camera');
const id = drafts()[0];
await win.keyboard.press('Space');
await count(1);
await rendered(id, 1);
{
  const { doc } = saved(id);
  const { rect, detected } = Object.values(doc.shots)[0];
  const deg = (rect.a * 180) / Math.PI;
  log(`page found: ${detected}, ${deg.toFixed(2)}°, ${Math.round(rect.w)}×${Math.round(rect.h)}`);
  assert.ok(detected);
  assert.ok(Math.abs(deg - PAGE.angle) < 1);
  assert.ok(Math.abs(rect.w - PAGE.w) < PAGE.w * 0.03 && Math.abs(rect.h - PAGE.h) < PAGE.h * 0.03);
  assert.ok((await level(T(`data/scans/${id}/pages/${doc.pages[0].id}.jpg`), ...MARK)) < 60, 'the mark is in the top left corner');
}

// 2 quick presses: every photo counts
for (let i = 0; i < 3; i++) await win.keyboard.press('Space');
await count(4);
await rendered(id, 4);
log('4 pages after 3 quick presses');

// 2b the foot pedal: a step takes a photo, also while a name is typed; not in the editor or behind the export box
const pedal = (what) => app.evaluate(({ BrowserWindow }, w) => { BrowserWindow.getAllWindows()[0].webContents.send('scan:pedal', w); }, what);
if (!exe) assert.ok(fs.existsSync(path.join(root, 'native/out', process.platform === 'win32' ? 'neo-pedal.exe' : 'neo-pedal')), 'the pedal helper is built');
assert.equal(await scan().getByText('or the pedal').count(), 0);
await pedal('ready');
await scan().getByText('or the pedal').waitFor();
await shot('02b-pedal');
await scan().getByLabel('Draft name').focus();
await pedal('press');
await count(5);
await rendered(id, 5);
await win.keyboard.press('Enter');
await button('Export', true).click();
await pedal('press');
await win.waitForTimeout(400);
await button('Cancel', true).click();
await pages().nth(4).getByRole('button', { name: 'Open page 5' }).click();
await pedal('press');
await win.waitForTimeout(400);
await count(5);
await pages().nth(4).hover();
await button('Delete page 5').click();
await count(4);
await win.keyboard.press('Escape');
await pedal('lost');
await until('pedal hint gone', async () => (await scan().getByText('or the pedal').count()) === 0);
log('foot pedal');

// 3 editing
await pages().nth(1).getByRole('button', { name: 'Open page 2' }).click();
await win.waitForTimeout(500);
await shot('03-crop');
await button('Clean up').click();
await button('Rotate right').click();
await until('page 2 turned', () => saved(id).doc.pages[1].rot === 90 && saved(id).doc.pages[1].w > saved(id).doc.pages[1].h);
const canvas = scan().getByLabel('The page. Drag to erase.');
await canvas.waitFor();
await win.waitForTimeout(500);
const c = await canvas.boundingBox();
await win.mouse.move(c.x + c.width * 0.45, c.y + c.height * 0.5);
await win.mouse.down();
await win.mouse.move(c.x + c.width * 0.55, c.y + c.height * 0.5, { steps: 6 });
await win.mouse.up();
await scan().getByLabel('Clean edges', { exact: true }).fill('30');
await until('eraser and edge cleaner saved', () => saved(id).doc.pages[1].strokes.length === 1 && saved(id).doc.margin > 0);
await win.waitForTimeout(900);
await shot('04-clean-up');
await pages().nth(3).hover();
await button('Delete page 4').click();
await count(3);
await button('Undo', true).last().click();
await count(4);
await rendered(id, 4);
log('crop, rotate, erase, edge cleaner, delete and undo');

// 4 export
const save = (filePath) => app.evaluate(({ dialog }, p) => { dialog.showSaveDialog = async () => ({ canceled: !p, filePath: p ?? '' }); }, filePath);
const pick = (dir) => app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, dir);
fs.mkdirSync(T('out'));
await save(null);
await button('Export', true).click();
await button('Choose where to save…').click();
await win.waitForTimeout(400);
assert.ok(await button('Choose where to save…').isEnabled(), 'back to the options');
assert.equal(await scan().getByRole('alert').count(), 0, 'cancelling is not an error');
await shot('05-export');
await save(T('out/scan.pdf'));
await button('Choose where to save…').click();
await button('Show in folder').waitFor();
await shot('06-exported');
{
  const doc = new mupdf.PDFDocument(fs.readFileSync(T('out/scan.pdf')));
  assert.equal(doc.countPages(), 4);
  const look = (n) => {
    const page = doc.loadPage(n), b = page.getBounds();
    return { b, png: Buffer.from(page.toPixmap(mupdf.Matrix.scale(1, 1), mupdf.ColorSpace.DeviceRGB, false).asPNG()) };
  };
  const first = look(0), second = look(1);
  assert.ok(first.b[3] > first.b[2] && second.b[2] > second.b[3], 'page 1 is upright, page 2 lies on its side');
  assert.ok((await level(first.png, ...MARK)) < 90, 'page 1: mark top left');
  assert.ok((await level(second.png, 0.905, 0.08)) < 90, 'page 2 was turned right: mark top right');
}
await button('Close', true).click();
await pick(T('out'));
await button('Export', true).click();
await button('JPEG images').click();
await scan().getByLabel('File name').fill('CON');
await button('Choose where to save…').click();
await button('Show in folder').waitFor();
assert.deepEqual(fs.readdirSync(T('out/CON_')), ['CON_-001.jpg', 'CON_-002.jpg', 'CON_-003.jpg', 'CON_-004.jpg']);
await button('Close', true).click();
assert.deepEqual(fs.readdirSync(T('out')).sort(), ['CON_', 'scan.pdf'], 'nothing half-written');
log('PDF, picture folder and cancel');

// 5 another tool: camera off, keys ignored, draft kept
await win.keyboard.press('Escape');
await live();
await win.evaluate(() => { window.testTracks = document.querySelector('.scan-root video').srcObject.getTracks(); });
await win.locator('.nav-item', { hasText: 'Rearrange' }).click();
await until('camera off', () => win.evaluate(() => window.testTracks.every((t) => t.readyState === 'ended')));
await win.keyboard.press('Space');
await win.waitForTimeout(500);
assert.equal(saved(id).doc.pages.length, 4);
await win.locator('.nav-item', { hasText: 'Scan to PDF' }).click();
await live();
await count(4);
log('camera off in other tools, back on in the scanner');

// 6 the camera is unplugged
await win.evaluate(() => document.querySelector('.scan-root video').srcObject.getTracks()[0].dispatchEvent(new Event('ended')));
await scan().getByText('No camera connected').waitFor();
await shot('07-unplugged');
await count(4);
await button('Try again').click();
await live();
log('unplugged and back');

// 7 the disk is full
await app.evaluate(() => { globalThis.neoScanDiskFull = true; });
await win.keyboard.press('Space');
await scan().getByText('out of space for scans').waitFor();
await win.waitForTimeout(500);
await count(4);
await app.evaluate(() => { globalThis.neoScanDiskFull = false; });
await win.keyboard.press('Space');
await count(5);
await rendered(id, 5);
log('full disk: told, nothing lost, works again');

// 7b the draft itself can't be written: the header doesn't claim it is saved, and it is saved later
await app.evaluate(() => { globalThis.neoScanDraftLocked = true; });
await scan().getByLabel('Draft name').fill('Renamed scan');
await scan().getByText('Not saved yet, trying again').waitFor();
await app.evaluate(() => { globalThis.neoScanDraftLocked = false; });
await scan().getByText('Saved on this computer', { exact: true }).waitFor();
assert.equal(saved(id).meta.name, 'Renamed scan');
await win.keyboard.press('Enter');
log('locked draft file: told, saved again by itself');

// 8 closing right after a photo
let n = 5;
const reopen = async () => {
  await start();
  await shot('08-resume');
  await button('Continue scanning').click();
  await count(n);
  await rendered(id, n);
  assert.equal(files(id, 'shots'), Object.keys(saved(id).doc.shots).length);
  await live();
};
for (const [what, leave] of [
  ['close', async () => { await closeWindow(); }],
  ['close twice', async () => { await closeWindow(); await closeWindow().catch(() => {}); }],
  ['Drafts, then close', async () => { await button('Drafts').click(); await closeWindow().catch(() => {}); }],
  ['quit', async () => { await app.evaluate(({ app: a }) => { a.quit(); }); }],
]) {
  const gone = closed();
  await win.keyboard.press('Space');
  await leave();
  await gone;
  n++;
  await reopen();
  log(`photo kept: ${what}`);
}
{
  await save(T('out/late.pdf'));
  await button('Export', true).click();
  const gone = closed();
  await button('Choose where to save…').click();
  await closeWindow();
  await gone;
  assert.deepEqual(fs.readdirSync(T('out')).filter((f) => f.endsWith('.part')), []);
  await reopen();
  log('closing during an export leaves no partial file');
}

// 9 a book spread from a photo file
await button('Drafts').click();
await button('New book scan').click();
await live();
const book = drafts().find((d) => d !== id);
const covers = () => { const { doc } = saved(book); return doc.pages.map((p) => doc.shots[p.shotId].cover ?? p.side); };
const file = () => scan().locator('input[type=file]');
// the scan asks for the front cover, the back cover and then the pages; the back cover stays last
await scan().getByText('Step 1 of 3').waitFor();
await shot('09a-front-cover');
await app.evaluate(() => { globalThis.neoScanDiskFull = true; });
await win.keyboard.press('Space');
await scan().getByText('out of space for scans').waitFor();
await scan().getByText('Step 1 of 3').waitFor(); // a failed photo is asked for again
await app.evaluate(() => { globalThis.neoScanDiskFull = false; });
await win.keyboard.press('Space');
await scan().getByText('Step 2 of 3').waitFor();
await count(1);
await shot('09b-back-cover');
await button('Drafts').click(); // the step is remembered
await button('Continue scanning').click();
await live();
await scan().getByText('Step 2 of 3').waitFor();
await win.keyboard.press('Space');
await scan().getByText('Step 3 of 3').waitFor();
await count(2);
await shot('09c-inside-pages');
await file().setInputFiles(T('spread.jpg'));
await count(4);
await rendered(book, 4);
assert.equal(await scan().getByText('Step 3 of 3').count(), 0);
assert.deepEqual(covers(), ['front', 'L', 'R', 'back']);
assert.match(await pages().nth(0).innerText(), /Front cover/);
assert.match(await pages().nth(1).innerText(), /Left/);
assert.match(await pages().nth(2).innerText(), /Right/);
assert.match(await pages().nth(3).innerText(), /Back cover/);
await scan().getByText('Next photo becomes page 4').waitFor();
await shot('09-book');
// a retaken cover is still one page and still the cover
await pages().nth(3).getByRole('button', { name: 'Open page 4' }).click();
await button('Retake').click();
await live();
await win.keyboard.press('Space');
await until('back cover retaken', async () => (await button('Take photo (Space)').count()) === 0);
await rendered(book, 4);
assert.deepEqual(covers(), ['front', 'L', 'R', 'back']);
log('book: front cover, back cover, then the pages between them');
{
  const fold = Object.values(saved(book).doc.shots).find((s) => s.mode === 'book').fold;
  log('book fold at', fold.toFixed(3));
  assert.ok(Math.abs(fold - 0.5) < 0.03);
}

// 10 delete a draft; a damaged one is reported and kept
await button('Drafts').click();
await scan().getByText('They use').waitFor();
await shot('10-drafts');
const card = scan().locator('div', { has: win.getByRole('button', { name: `Open ${saved(book).meta.name}` }) }).last();
await card.getByRole('button', { name: 'Delete' }).click();
await card.getByRole('button', { name: 'Click again to delete' }).click();
await until('book folder gone', () => !fs.existsSync(T(`data/scans/${book}`)));
for (const f of ['draft.json', 'draft.json.bak']) fs.writeFileSync(T(`data/scans/${id}/${f}`), '{');
const gone = closed();
await closeWindow();
await gone;
await start();
await scan().getByText('A draft could not be read').waitFor();
await shot('11-damaged');
assert.ok(files(id, 'shots') > 0);
log('delete, and a damaged draft');

await app.close();
const real = errors.filter((e) => !/Electron Security Warning/.test(e));
assert.deepEqual(real, [], 'no console errors');
fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log('scanner ok');
