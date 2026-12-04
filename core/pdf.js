import fs from 'node:fs';
import path from 'node:path';
import * as mupdf from 'mupdf';
import sharp from 'sharp';
import { PDFDocument as LibDoc } from 'pdf-lib';
import { outPath, outDir, sizeOf } from './util.js';

const SAVE = 'garbage=4,compress=yes';

function open(file, password) {
  const doc = new mupdf.PDFDocument(fs.readFileSync(file));
  if (doc.needsPassword()) {
    if (!password || !doc.authenticatePassword(password)) {
      const err = new Error(password ? 'That password is not correct.' : 'This PDF needs a password to open.');
      err.code = 'PASSWORD';
      throw err;
    }
  }
  return doc;
}

function save(doc, out, options = SAVE) {
  fs.writeFileSync(out, doc.saveToBuffer(options).asUint8Array());
  return out;
}

export function info(file, password) {
  const raw = new mupdf.PDFDocument(fs.readFileSync(file));
  const locked = raw.needsPassword();
  if (locked && !(password && raw.authenticatePassword(password))) return { pages: 0, locked: true, size: sizeOf(file) };
  return { pages: raw.countPages(), locked, size: sizeOf(file) };
}

/** JPEG data URLs for the given 1-based page numbers, `width` px wide. */
export function thumbs(file, pages, width = 220, password) {
  const doc = open(file, password);
  return pages.map((n) => {
    const page = doc.loadPage(n - 1);
    const b = page.getBounds();
    const s = width / Math.max(1, b[2] - b[0]);
    const pix = page.toPixmap(mupdf.Matrix.scale(s, s), mupdf.ColorSpace.DeviceRGB, false);
    return 'data:image/jpeg;base64,' + Buffer.from(pix.asJPEG(70)).toString('base64');
  });
}

// ---------- compress ----------

const PRESETS = [
  { q: 82, cap: 2400 }, // light
  { q: 65, cap: 1700 }, // balanced
  { q: 45, cap: 1200 }, // strong
  { q: 32, cap: 900 },
  { q: 22, cap: 650 },
  { q: 15, cap: 450 },
];

async function recompress(file, { q, cap }) {
  const doc = new mupdf.PDFDocument(fs.readFileSync(file));
  const n = doc.countObjects();
  for (let i = 1; i < n; i++) {
    try {
      const ref = doc.newIndirect(i);
      const obj = ref.resolve();
      if (!ref.isStream()) continue;
      const sub = obj.get('Subtype');
      if (!sub.isName() || sub.asName() !== 'Image') continue;
      const im = obj.get('ImageMask');
      if (im.isBoolean() && im.asBoolean()) continue;
      if (!obj.get('Mask').isNull()) continue;
      const oldLen = ref.readRawStream().asUint8Array().length;
      if (oldLen < 4096) continue;
      const png = Buffer.from(doc.loadImage(ref).toPixmap().asPNG());
      const { data, info: inf } = await sharp(png)
        .resize({ width: cap, height: cap, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: q, mozjpeg: true })
        .toBuffer({ resolveWithObject: true });
      if (inf.channels !== 1 && inf.channels !== 3) continue;
      if (data.length >= oldLen) continue;
      ref.writeRawStream(data);
      obj.put('Filter', doc.newName('DCTDecode'));
      obj.delete('DecodeParms');
      obj.delete('Decode');
      obj.put('Width', inf.width);
      obj.put('Height', inf.height);
      obj.put('BitsPerComponent', 8);
      obj.put('ColorSpace', doc.newName(inf.channels === 1 ? 'DeviceGray' : 'DeviceRGB'));
    } catch {
      // an image we cannot safely rewrite stays as it is
    }
  }
  return Buffer.from(doc.saveToBuffer(SAVE).asUint8Array());
}

/** level: 1 light, 2 balanced, 3 strong; or targetKB to shrink until the file fits. */
export async function compress({ file, level = 2, targetKB }) {
  const before = sizeOf(file);
  const out = outPath(file, ' (compressed)', '.pdf');
  let best = null;
  let warning = null;
  if (targetKB) {
    const limit = targetKB * 1024;
    if (before <= limit) best = fs.readFileSync(file);
    else {
      // walk down the presets until one fits, then search between it and the one before for the best quality that still fits
      let fitAt = -1;
      for (let k = 0; k < PRESETS.length; k++) {
        const buf = await recompress(file, PRESETS[k]);
        if (!best || buf.length < best.length) best = buf;
        if (buf.length <= limit) { fitAt = k; break; }
      }
      if (fitAt > 0) {
        let lo = PRESETS[fitAt], hi = PRESETS[fitAt - 1];
        for (let step = 0; step < 4; step++) {
          const mid = { q: Math.round((lo.q + hi.q) / 2), cap: Math.round((lo.cap + hi.cap) / 2) };
          if (mid.q === lo.q || mid.q === hi.q) break;
          const buf = await recompress(file, mid);
          if (buf.length <= limit) { best = buf; lo = mid; } else hi = mid;
        }
      }
      if (best.length > limit) warning = `Could not reach ${targetKB} KB. This is the smallest version.`;
    }
  } else {
    best = await recompress(file, PRESETS[level - 1]);
    if (best.length >= before) {
      best = fs.readFileSync(file);
      warning = 'This PDF could not be made smaller.';
    }
  }
  fs.writeFileSync(out, best);
  return { outputs: [out], before, after: best.length, warning };
}

// ---------- combine / split / rearrange ----------

export function combine({ files }) {
  const dst = new mupdf.PDFDocument();
  for (const f of files) {
    const src = open(f);
    for (let i = 0; i < src.countPages(); i++) dst.graftPage(-1, src, i);
  }
  const out = outPath(files[0], ' (combined)', '.pdf');
  return { outputs: [save(dst, out)] };
}

/** ends: last page (1-based) of every piece except the final one, e.g. [5, 10] gives 1-5, 6-10, 11-last. */
export function split({ file, ends }) {
  const src = open(file);
  const total = src.countPages();
  const bounds = [...ends, total];
  let start = 1;
  const ranges = bounds.map((end) => {
    if (!Number.isInteger(end) || end < start || end > total) throw new Error('The page numbers must go up and each PDF needs at least one page.');
    const r = [start, end];
    start = end + 1;
    return r;
  });
  const outputs = ranges.map(([a, b], k) => {
    const dst = new mupdf.PDFDocument();
    for (let p = a; p <= b; p++) dst.graftPage(-1, src, p - 1);
    return save(dst, outPath(file, ` (part ${k + 1}, pages ${a}-${b})`, '.pdf'));
  });
  return { outputs };
}

/** pages: [{ page: 1-based source page, rotate: 0|90|180|270 }] in the new order; omitted pages are removed. */
export function rearrange({ file, pages }) {
  const src = open(file);
  const dst = new mupdf.PDFDocument();
  pages.forEach(({ page, rotate = 0 }, i) => {
    dst.graftPage(-1, src, page - 1);
    if (rotate) {
      const obj = dst.loadPage(i).getObject();
      const cur = obj.getInheritable('Rotate');
      obj.put('Rotate', ((cur.isNumber() ? cur.asNumber() : 0) + rotate) % 360);
    }
  });
  return { outputs: [save(dst, outPath(file, ' (rearranged)', '.pdf'))] };
}

// ---------- unlock ----------

export function unlock({ file, password }) {
  const doc = open(file, password);
  return { outputs: [save(doc, outPath(file, ' (unlocked)', '.pdf'), 'garbage=4,compress=yes,encrypt=none')] };
}

// ---------- PDF <-> JPG ----------

export function toJpg({ file, dpi = 150 }) {
  const doc = open(file);
  const dir = outDir(file, ' (JPG)');
  const n = doc.countPages();
  const pad = String(n).length;
  const s = dpi / 72;
  const outputs = [];
  for (let i = 0; i < n; i++) {
    const pix = doc.loadPage(i).toPixmap(mupdf.Matrix.scale(s, s), mupdf.ColorSpace.DeviceRGB, false);
    const p = path.join(dir, `page ${String(i + 1).padStart(pad, '0')}.jpg`);
    fs.writeFileSync(p, pix.asJPEG(88));
    outputs.push(p);
  }
  return { outputs, folder: dir };
}

/** One image per page, page sized to the image, in the order given. */
export async function fromImages({ files }) {
  const pdf = await LibDoc.create();
  for (const f of files) {
    const isJpg = /\.jpe?g$/i.test(f);
    const meta = await sharp(f).metadata();
    const upright = !meta.orientation || meta.orientation === 1;
    const bytes = isJpg && upright ? fs.readFileSync(f) : await sharp(f).rotate().jpeg({ quality: 90 }).toBuffer();
    const img = await pdf.embedJpg(bytes);
    const page = pdf.addPage([img.width, img.height]);
    page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
  }
  const out = outPath(files[0], ' (PDF)', '.pdf');
  fs.writeFileSync(out, await pdf.save());
  return { outputs: [out] };
}
