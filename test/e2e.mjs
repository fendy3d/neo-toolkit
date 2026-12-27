// Drives the real app window through every tool using the sample files made by smoke.mjs.
// Run: npm test && node test/e2e.mjs [screenshot-folder]
import { _electron as electron } from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import assert from 'node:assert/strict';

const root = path.join(import.meta.dirname, '..');
const S = (n) => path.join(root, 'test', 'out', n);
const shots = process.argv[2];
if (shots) fs.mkdirSync(shots, { recursive: true });
const exe = process.env.NEO_EXE; // set to test a packaged build
const env = { ...process.env, NEO_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'neo-e2e-')) };
const app = await electron.launch(exe ? { executablePath: exe, env } : { args: [root], env });
const win = await app.firstWindow();
const errors = [];
win.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
win.on('pageerror', (e) => errors.push(String(e)));
await win.waitForSelector('.nav');

const pickNext = (files) => app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: f }); }, files);
const shot = async (n) => { if (shots) await win.screenshot({ path: path.join(shots, n + '.png') }); };
const tool = async (group, label) => { await win.locator('.group', { hasText: group }).locator('.nav-item', { hasText: label }).click(); };
const panel = () => win.locator('.main > div:not([hidden])');
const choose = async (files) => { await pickNext(files); await panel().locator('.drop').click(); };
const done = async (timeout = 120000) => {
  const r = panel().locator('.result').last();
  await r.waitFor({ timeout });
  const t = await panel().locator('.result').allInnerTexts();
  return t.join(' | ');
};
const log = (...a) => console.log('·', ...a);

// 1 compress PDF: by strength, then to a target
await tool('PDF', 'Compress');
await choose([S('six.pdf')]);
await panel().locator('.primary').click();
log('pdf compress:', (await done()).replace(/\n/g, ' '));
await panel().getByText('To a target size').click();
await panel().locator('#target').fill('600');
await panel().locator('.primary').click();
await win.waitForTimeout(300);
log('pdf target 600:', (await done()).replace(/\n/g, ' '));
await shot('01-pdf-compress');

// 2 combine: thumbnails, reorder by drag, run
await tool('PDF', 'Combine');
await choose([S('six.pdf'), S('six (compressed).pdf'), S('locked (unlocked).pdf')]);
await panel().locator('.card img').nth(2).waitFor();
const names = () => panel().locator('.card .name').allInnerTexts();
const before = await names();
const c0 = await panel().locator('.card').nth(0).boundingBox();
const c2 = await panel().locator('.card').nth(2).boundingBox();
await win.mouse.move(c0.x + c0.width / 2, c0.y + c0.height / 2);
await win.mouse.down();
await win.mouse.move(c0.x + c0.width, c0.y + c0.height / 2, { steps: 5 });
await win.mouse.move(c2.x + c2.width / 2, c2.y + c2.height / 2, { steps: 10 });
await shot('02-combine-dragging');
await win.mouse.up();
const after = await names();
assert.deepEqual(after, [before[1], before[2], before[0]], 'drag moved first card to the end');
await panel().locator('.primary').click();
log('combine:', (await done()).replace(/\n/g, ' '));

// 3 split into 3
await tool('PDF', 'Split');
await choose([S('six.pdf')]);
await panel().locator('.stepper').waitFor();
await panel().getByLabel('One more PDF').click();
await panel().getByLabel('Last page of PDF 1').fill('1');
await panel().getByLabel('Last page of PDF 2').fill('4');
await panel().locator('.pv-thumb img').nth(4).waitFor();
assert.equal(await panel().locator('.pv-thumb').count(), 5, 'preview: 1 + 2 + 2 thumbnails');
await shot('03-split');
await panel().locator('.primary').click();
log('split:', (await done()).replace(/\n/g, ' '));
await panel().getByLabel('Last page of PDF 2').fill('1');
assert.ok(await panel().getByRole('alert').isVisible(), 'bad numbers warn');

// 4 unlock: wrong then right password
await tool('PDF', 'Unlock');
await choose([S('locked.pdf')]);
await panel().locator('.primary').click();
log('unlock without password:', await done());
await panel().locator('#pw').fill('abc');
await panel().locator('.primary').click();
await win.waitForTimeout(500);
log('unlock:', (await done()).replace(/\n/g, ' '));
await shot('04-unlock');

// 5 PDF <-> JPG both ways
await tool('PDF', 'PDF ↔ JPG');
await choose([S('six.pdf')]);
await panel().locator('.primary').click();
log('pdf to jpg:', (await done()).replace(/\n/g, ' '));
await panel().getByText('JPG to PDF').click();
await choose([S('photo.jpg'), S('pic.png')]);
await panel().locator('.card img').nth(1).waitFor();
await shot('05-jpg-to-pdf');
await panel().locator('.primary').click();
log('jpg to pdf:', (await done()).replace(/\n/g, ' '));

// 6 rearrange
await tool('PDF', 'Rearrange');
await choose([S('six.pdf')]);
await panel().locator('.card img').nth(5).waitFor();
await panel().locator('.card').nth(5).click();
await panel().getByText('Move earlier').click();
await panel().getByText('Rotate').click();
await panel().locator('.card').nth(0).click();
await panel().getByText('Remove page').click();
assert.deepEqual(await panel().locator('.card .name').allInnerTexts(), ['Page 2', 'Page 3', 'Page 4', 'Page 6', 'Page 5']);
await shot('06-rearrange');
await panel().locator('.primary').click();
log('rearrange:', (await done()).replace(/\n/g, ' '));

// 7 compress video to a target
await tool('Video', 'Compress');
await choose([S('clip.mkv')]);
await panel().getByText('To a target size').click();
await panel().locator('#target').fill('1');
await panel().locator('.primary').click();
log('video target 1MB:', (await done()).replace(/\n/g, ' '));
await shot('07-video-compress');

// 8 trim video with the blade
await tool('Video', 'Trim');
await choose([S('clip.mkv')]);
const tl = panel().locator('.timeline');
await tl.waitFor();
await win.waitForTimeout(1500);
const playable = await panel().locator('video').evaluate((v) => v.readyState).catch(() => -1);
log('video preview readyState:', playable, '| waveform:', await tl.evaluate((e) => e.style.backgroundImage.slice(0, 22)));
await panel().getByRole('button', { name: 'Blade' }).click();
const b = await tl.boundingBox();
const at = (f) => [b.x + b.width * f, b.y + b.height * 0.6];
await win.mouse.move(...at(0.25));
await win.mouse.click(...at(0.25));
await win.mouse.move(...at(0.4), { steps: 4 });
const t = await panel().locator('video').evaluate((v) => v.currentTime).catch(() => null);
log('preview follows blade: currentTime at 40% =', t);
await shot('08-trim-blade');
await win.mouse.click(...at(0.75));
assert.equal(await panel().locator('.part').count(), 3, 'two cuts give three parts');
// remove a cut with its x, then add it back
await panel().locator('.cut').first().hover();
await panel().locator('.cut button').first().click();
assert.equal(await panel().locator('.part').count(), 2, 'removing a cut leaves two parts');
await win.mouse.click(...at(0.25));
assert.equal(await panel().locator('.part').count(), 3);
await panel().locator('.part input').nth(1).uncheck();
assert.equal(await panel().locator('.primary').innerText(), 'Export 2 files');
await panel().locator('.primary').click();
log('trim video:', (await done()).replace(/\n/g, ' '));

// 9 convert: mkv not offered for an mkv
await tool('Video', 'Convert');
await choose([S('clip.mkv')]);
await win.waitForTimeout(300);
assert.deepEqual(await panel().locator('.pills button').allInnerTexts(), ['MP4', 'MP3', 'M4A']);
await panel().getByRole('button', { name: 'MP3', exact: true }).click();
assert.equal(await panel().locator('.primary').innerText(), 'Convert to MP3');
await shot('09-convert');
await panel().locator('.primary').click();
log('convert to mp3:', (await done()).replace(/\n/g, ' '));
// a video with no sound does not stop the rest of the batch
await choose([S('silent.mp4')]);
await panel().locator('.primary').click();
const batch = await done();
assert.match(batch, /Saved 1 file/);
assert.match(batch, /silent\.mp4: This video has no sound/);
log('mp3 batch:', batch.replace(/\n/g, ' '));

// 10 images
await tool('Image', 'Compress');
await choose([S('photo.jpg'), S('pic.png')]);
await panel().getByText('To a target size').click();
await panel().locator('#target').fill('200');
await panel().locator('.primary').click();
log('images target 200KB:', (await done()).replace(/\n/g, ' '));
await shot('10-image-compress');

// 11 trim audio
await tool('Audio', 'Trim');
await choose([S('voice.m4a')]);
await panel().locator('.timeline').waitFor();
await win.waitForTimeout(800);
await panel().getByRole('button', { name: 'Blade' }).click();
const ab = await panel().locator('.timeline').boundingBox();
await win.mouse.click(ab.x + ab.width * 0.5, ab.y + 50);
assert.equal(await panel().locator('.part').count(), 2);
await shot('11-trim-audio');
await panel().locator('.primary').click();
log('trim audio:', (await done()).replace(/\n/g, ' '));

console.log(errors.length ? 'CONSOLE ERRORS:\n' + errors.join('\n') : 'no console errors');
await app.close();
