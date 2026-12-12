// End-to-end check of every tool on generated sample files. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import sharp from 'sharp';
import * as mupdf from 'mupdf';
import ffmpegStatic from 'ffmpeg-static';
import { PDFDocument } from 'pdf-lib';
import * as pdf from '../core/pdf.js';
import { each, sizeOf } from '../core/util.js';
import * as image from '../core/image.js';
import * as media from '../core/media.js';

const dir = path.join(import.meta.dirname, 'out');
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
const P = (n) => path.join(dir, n);
const pages = (f, pw) => pdf.info(f, pw).pages;
const kb = (f) => Math.round(fs.statSync(f).size / 1024);

async function photo(w, h, seed) {
  // a noisy gradient: compresses like a real photo
  const raw = Buffer.alloc(w * h * 3);
  let s = seed;
  for (let i = 0; i < raw.length; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; raw[i] = ((i / 3 % w) / w * 200 + (s >> 16) % 56) | 0; }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } });
}

test('setup samples', async () => {
  const doc = await PDFDocument.create();
  for (let i = 0; i < 6; i++) {
    const jpg = await (await photo(1800, 2400, i + 1)).jpeg({ quality: 95 }).toBuffer();
    const img = await doc.embedJpg(jpg);
    const page = doc.addPage([595, 842]);
    page.drawImage(img, { x: 40, y: 60, width: 515, height: 687 });
    page.drawText(`Page ${i + 1}`, { x: 40, y: 800, size: 24 });
  }
  fs.writeFileSync(P('six.pdf'), await doc.save());
  const m = new mupdf.PDFDocument(fs.readFileSync(P('six.pdf')));
  fs.writeFileSync(P('locked.pdf'), m.saveToBuffer('encrypt=aes-256,user-password=abc,owner-password=xyz').asUint8Array());
  await (await photo(3000, 2000, 9)).jpeg({ quality: 95 }).toFile(P('photo.jpg'));
  await (await photo(1600, 1200, 5)).png().toFile(P('pic.png'));
  const r = spawnSync(ffmpegStatic, ['-y', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=30:d=12', '-f', 'lavfi', '-i', 'sine=f=440:d=12', '-c:v', 'libx264', '-crf', '12', '-c:a', 'aac', '-shortest', P('clip.mkv')]);
  assert.equal(r.status, 0, String(r.stderr).slice(-400));
  spawnSync(ffmpegStatic, ['-y', '-f', 'lavfi', '-i', 'sine=f=300:d=20', '-c:a', 'aac', P('voice.m4a')]);
  assert.equal(pages(P('six.pdf')), 6);
});

test('pdf compress by level and to target', async () => {
  const a = await pdf.compress({ file: P('six.pdf'), level: 2 });
  assert.ok(a.after < a.before * 0.8, `level 2: ${a.before} -> ${a.after}`);
  assert.equal(pages(a.outputs[0]), 6);
  const t = await pdf.compress({ file: P('six.pdf'), targetKB: 600 });
  assert.ok(kb(t.outputs[0]) <= 600, `target 600KB got ${kb(t.outputs[0])}KB ${t.warning}`);
  assert.equal(pages(t.outputs[0]), 6);
  const u = await pdf.compress({ file: P('six.pdf'), targetKB: 5 });
  assert.ok(u.warning, 'impossible target should warn');
  // compressed pages still render
  assert.ok(pdf.thumbs(t.outputs[0], [1, 6]).every((d) => d.length > 2000));
  console.log('pdf', kb(P('six.pdf')), 'KB -> level2', Math.round(a.after / 1024), 'KB, target600', kb(t.outputs[0]), 'KB, target5', kb(u.outputs[0]), 'KB');
});

test('pdf combine, split, rearrange', () => {
  const c = pdf.combine({ files: [P('six.pdf'), P('six.pdf')] });
  assert.equal(pages(c.outputs[0]), 12);
  const s = pdf.split({ file: P('six.pdf'), ends: [1, 4] });
  assert.deepEqual(s.outputs.map((f) => pages(f)), [1, 3, 2]);
  assert.throws(() => pdf.split({ file: P('six.pdf'), ends: [4, 2] }));
  const r = pdf.rearrange({ file: P('six.pdf'), pages: [{ page: 6 }, { page: 1, rotate: 90 }, { page: 3 }] });
  assert.equal(pages(r.outputs[0]), 3);
  const d = new mupdf.PDFDocument(fs.readFileSync(r.outputs[0]));
  assert.match(d.loadPage(0).toStructuredText().asText(), /Page 6/);
  assert.match(d.loadPage(2).toStructuredText().asText(), /Page 3/);
  const b = d.loadPage(1).getBounds();
  assert.ok(b[2] - b[0] > b[3] - b[1], 'rotated page is landscape');
});

test('pdf unlock', () => {
  assert.equal(pdf.info(P('locked.pdf')).locked, true);
  assert.throws(() => pdf.unlock({ file: P('locked.pdf') }), /password/);
  assert.throws(() => pdf.unlock({ file: P('locked.pdf'), password: 'nope' }), /not correct/);
  const u = pdf.unlock({ file: P('locked.pdf'), password: 'abc' });
  const i = pdf.info(u.outputs[0]);
  assert.equal(i.locked, false);
  assert.equal(i.pages, 6);
});

test('pdf <-> jpg', async () => {
  const j = pdf.toJpg({ file: P('six.pdf') });
  assert.equal(j.outputs.length, 6);
  const m = await sharp(j.outputs[0]).metadata();
  assert.equal(m.format, 'jpeg');
  assert.ok(m.width > 1200);
  const p = await pdf.fromImages({ files: [P('photo.jpg'), P('pic.png')] });
  assert.equal(pages(p.outputs[0]), 2);
});

test('image compress', async () => {
  const a = await image.compress({ file: P('photo.jpg'), level: 2 });
  assert.ok(a.after < a.before);
  const t = await image.compress({ file: P('photo.jpg'), targetKB: 200 });
  assert.ok(kb(t.outputs[0]) <= 200, `jpg target 200 got ${kb(t.outputs[0])}`);
  assert.equal((await sharp(t.outputs[0]).metadata()).format, 'jpeg');
  const p = await image.compress({ file: P('pic.png'), targetKB: 150 });
  assert.ok(kb(p.outputs[0]) <= 150, `png target 150 got ${kb(p.outputs[0])}`);
  assert.equal((await sharp(p.outputs[0]).metadata()).format, 'png');
  console.log('jpg', kb(P('photo.jpg')), '-> level2', Math.round(a.after / 1024), 'target200', kb(t.outputs[0]), '| png', kb(P('pic.png')), '-> target150', kb(p.outputs[0]));
});

test('video compress', async () => {
  const before = (await media.probe(P('clip.mkv'))).size;
  const a = await media.compressVideo({ file: P('clip.mkv'), level: 3 });
  assert.ok(a.after < before, `level3 ${before} -> ${a.after}`);
  const t = await media.compressVideo({ file: P('clip.mkv'), targetMB: 1 });
  assert.ok(t.after <= 1024 * 1024 * 1.03, `target 1MB got ${t.after}`);
  const m = await media.probe(t.outputs[0]);
  assert.ok(Math.abs(m.duration - 12) < 0.5);
  console.log('video', Math.round(before / 1024), 'KB -> level3', Math.round(a.after / 1024), 'KB, target 1MB', Math.round(t.after / 1024), 'KB');
});

test('trim video and audio', async () => {
  const v = await media.trim({ file: P('clip.mkv'), parts: [{ start: 0, end: 3.5, index: 1 }, { start: 8, end: 12, index: 3 }] });
  assert.equal(v.outputs.length, 2);
  const d = await Promise.all(v.outputs.map(async (f) => (await media.probe(f)).duration));
  assert.ok(Math.abs(d[0] - 3.5) < 0.15 && Math.abs(d[1] - 4) < 0.15, `durations ${d}`);
  assert.match(v.outputs[1], /part 3\)\.mkv$/);
  const a = await media.trim({ file: P('voice.m4a'), parts: [{ start: 5, end: 12 }] });
  assert.ok(Math.abs((await media.probe(a.outputs[0])).duration - 7) < 0.2);
});

test('convert to mp3', async () => {
  const run = (args) => assert.equal(spawnSync(ffmpegStatic, ['-y', ...args]).status, 0);
  const video = ['-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=15:d=3'];
  const tone = (f) => ['-f', 'lavfi', '-i', `sine=f=${f}:d=3`];
  run([...video, '-c:v', 'libx264', P('silent.mp4')]);
  run([...video, ...tone(440), ...tone(880), '-map', '0:v', '-map', '1:a', '-map', '2:a', '-c:v', 'libx264', '-c:a', 'aac', P('two.mkv')]);

  const size = sizeOf(P('clip.mkv'));
  for (const src of ['clip.mkv', 'voice.m4a']) {
    const r = await media.convert({ file: P(src), to: 'mp3' });
    assert.match(r.outputs[0], /\.mp3$/);
    const meta = await media.probe(r.outputs[0]);
    assert.ok(!meta.hasVideo && meta.hasAudio && meta.acodec === 'mp3');
    assert.ok(Math.abs(meta.duration - (await media.probe(P(src))).duration) < 0.3);
  }
  assert.equal(sizeOf(P('clip.mkv')), size);
  await assert.rejects(media.convert({ file: P('silent.mp4'), to: 'mp3' }), /no sound/);
  assert.ok(!fs.existsSync(P('silent.mp3')));
  assert.match((await media.convert({ file: P('two.mkv'), to: 'mp3' })).warning, /2 sound tracks/);

  // in a batch, one unusable file does not stop the others
  const fn = (file, p) => media.convert({ file, to: 'mp3' }, p);
  const batch = await each([P('silent.mp4'), P('clip.mkv')], fn, undefined, { keepGoing: true });
  assert.equal(batch.outputs.length, 1);
  assert.match(batch.warnings[0], /silent\.mp4: .*no sound/);
  await assert.rejects(each([P('silent.mp4'), P('silent.mp4')], fn, undefined, { keepGoing: true }), /None of the files/);
});

test('convert', async () => {
  const mp4 = await media.convert({ file: P('clip.mkv'), to: 'mp4' });
  const m = await media.probe(mp4.outputs[0]);
  assert.ok(m.hasVideo && m.hasAudio && Math.abs(m.duration - 12) < 0.3);
  const m4a = await media.convert({ file: P('clip.mkv'), to: 'm4a' });
  const a = await media.probe(m4a.outputs[0]);
  assert.ok(!a.hasVideo && a.hasAudio);
  const mkv = await media.convert({ file: mp4.outputs[0], to: 'mkv' });
  assert.ok((await media.probe(mkv.outputs[0])).hasVideo);
  await assert.rejects(media.convert({ file: P('clip.mkv'), to: 'mkv' }));
  assert.ok((await media.waveform(P('voice.m4a'))).startsWith('data:image/png'));
});
