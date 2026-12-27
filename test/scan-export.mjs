// Scanner exports (core/scan-export.js). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import * as mupdf from 'mupdf';
import { freshDir, safeName, startJpeg, startJpegFolder, startPdf } from '../core/scan-export.js';

const fresh = () => fs.mkdtempSync(path.join(os.tmpdir(), 'neo-export-'));
const jpg = (width, height, background = '#336699') => sharp({ create: { width, height, channels: 3, background } }).jpeg().toBuffer();
const A4 = { widthPt: 595.28, heightPt: 841.89 };

/** Red value of the page (72 dpi) at a point measured from the top left. */
function pixels(file, n = 0) {
  const page = new mupdf.PDFDocument(fs.readFileSync(file)).loadPage(n);
  const pix = page.toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, false);
  const data = pix.getPixels(), stride = pix.getStride();
  return (x, y) => data[y * stride + x * 3];
}

test('pdf: one page per image, right size, image placed', async () => {
  const dest = path.join(fresh(), 'a.pdf');
  const out = startPdf(dest, 'My scan');
  await out.addPage(await jpg(400, 200), { ...A4, x: 100, y: 50, w: 400, h: 200 });
  await out.addPage(await jpg(300, 400), { ...A4, x: 0, y: 0, w: 595.28, h: 793.7 });
  const r = await out.finish();
  assert.deepEqual(r, { path: dest, name: 'a.pdf', bytes: fs.statSync(dest).size });
  const doc = new mupdf.PDFDocument(fs.readFileSync(dest));
  assert.equal(doc.countPages(), 2);
  const b = doc.loadPage(0).getBounds();
  assert.ok(Math.abs(b[2] - 595.28) < 0.1 && Math.abs(b[3] - 841.89) < 0.1);
  assert.equal(doc.getMetaData('info:Title'), 'My scan');
  const at = pixels(dest);
  assert.ok(at(300, 150) < 80, 'inside the image');
  assert.equal(at(300, 40), 255, 'above it is white');
  assert.equal(at(300, 260), 255, 'below it is white');
  assert.equal(at(90, 150), 255, 'left of it is white');
});

test('pdf: a landscape image gets a landscape page', async () => {
  const dest = path.join(fresh(), 'a.pdf');
  const out = startPdf(dest, 'x');
  await out.addPage(await jpg(400, 300), { widthPt: 841.89, heightPt: 595.28, x: 0, y: 0, w: 793.7, h: 595.28 });
  await out.finish();
  const b = new mupdf.PDFDocument(fs.readFileSync(dest)).loadPage(0).getBounds();
  assert.ok(b[2] > b[3]);
});

test('single jpeg is byte-identical to the page image', async () => {
  const dest = path.join(fresh(), 'a.jpg');
  const bytes = await jpg(50, 60);
  const out = startJpeg(dest);
  await out.addPage(bytes);
  assert.equal((await out.finish()).bytes, bytes.length);
  assert.deepEqual(fs.readFileSync(dest), bytes);
});

test('jpeg folder: pages in order', async () => {
  const dir = freshDir(fresh(), 'Name');
  const pages = [await jpg(10, 10), await jpg(20, 10)];
  const out = startJpegFolder(dir, 'Name');
  for (const p of pages) await out.addPage(p);
  const r = await out.finish();
  assert.deepEqual(r, { path: dir, name: 'Name', bytes: pages[0].length + pages[1].length });
  assert.deepEqual(fs.readdirSync(dir), ['Name-001.jpg', 'Name-002.jpg']);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'Name-002.jpg')), pages[1]);
});

test('freshDir never reuses an existing folder', () => {
  const root = fresh();
  assert.equal(freshDir(root, 'Math 2.1'), path.join(root, 'Math 2.1'));
  assert.equal(freshDir(root, 'Math 2.1'), path.join(root, 'Math 2.1 (2)'));
  assert.equal(freshDir(root, 'Math 2.1'), path.join(root, 'Math 2.1 (3)'));
});

test('safeName gives a name both systems accept', () => {
  const cases = { CON: 'CON_', lpt1: 'lpt1_', 'nul.txt': 'nul_.txt', 'Math 2.': 'Math 2', 'A/B?': 'A-B-', 'a\tb': 'a-b', '': 'scan', '...': 'scan', 'Console': 'Console', '数学 1': '数学 1' };
  for (const [from, to] of Object.entries(cases)) assert.equal(safeName(from), to, JSON.stringify(from));
});

test('cancel removes everything it wrote', async () => {
  const root = fresh();
  const spec = { ...A4, x: 0, y: 0, w: 100, h: 100 };
  const dir = freshDir(root, 'Name');
  for (const out of [startPdf(path.join(root, 'a.pdf'), 'x'), startJpeg(path.join(root, 'a.jpg')), startJpegFolder(dir, 'Name')]) {
    await out.addPage(await jpg(10, 10), spec);
    await out.cancel();
  }
  assert.deepEqual(fs.readdirSync(root), []);
});

test('a failed finish keeps what was there and leaves no temp file', async () => {
  const root = fresh();
  const dest = path.join(root, 'a.pdf');
  fs.mkdirSync(dest);
  fs.writeFileSync(path.join(dest, 'keep.txt'), 'keep');
  const out = startPdf(dest, 'x');
  await out.addPage(await jpg(10, 10), { ...A4, x: 0, y: 0, w: 10, h: 10 });
  await assert.rejects(out.finish());
  assert.equal(fs.readFileSync(path.join(dest, 'keep.txt'), 'utf8'), 'keep');
  assert.deepEqual(fs.readdirSync(root), ['a.pdf']);
});

test('errors are explained in plain words', async () => {
  for (const [code, text] of [['EBUSY', /Could not save "a.pdf". Close it if it is open in another program/], ['ENOSPC', /not enough space/], ['ENOENT', /^Error: Could not save "a.pdf" there. Choose another folder.$/]]) {
    const root = fresh();
    const rename = async () => { throw Object.assign(new Error('x'), { code }); };
    const out = startPdf(path.join(root, 'a.pdf'), 'x', { rename });
    await out.addPage(await jpg(10, 10), { ...A4, x: 0, y: 0, w: 10, h: 10 });
    await assert.rejects(out.finish(), text);
    assert.deepEqual(fs.readdirSync(root), []);
  }
});
