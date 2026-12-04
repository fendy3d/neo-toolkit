import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { outPath, sizeOf } from './util.js';

const LEVEL_Q = [82, 68, 50];

function encode(img, fmt, q) {
  if (fmt === 'png') return img.png({ palette: true, quality: q, compressionLevel: 9, effort: 4 });
  if (fmt === 'webp') return img.webp({ quality: q });
  return img.jpeg({ quality: q, mozjpeg: true });
}

async function render(file, fmt, q, scale, meta) {
  let img = sharp(file).rotate();
  if (scale < 1) img = img.resize({ width: Math.max(16, Math.round(meta.width * scale)) });
  return encode(img, fmt, q).toBuffer();
}

/** level: 1 light, 2 balanced, 3 strong; or targetKB to shrink until the file fits. Output keeps the format. */
export async function compress({ file, level = 2, targetKB }) {
  const ext = path.extname(file).toLowerCase();
  const fmt = ext === '.png' ? 'png' : ext === '.webp' ? 'webp' : 'jpeg';
  const outExt = fmt === 'jpeg' && !/\.jpe?g$/.test(ext) ? '.jpg' : ext;
  const meta = await sharp(file).metadata();
  const before = sizeOf(file);
  let best;
  let warning = null;

  if (targetKB) {
    const limit = targetKB * 1024;
    if (before <= limit && outExt === ext) best = fs.readFileSync(file);
    else {
      // lower quality first, then make the picture smaller
      let scale = 1;
      for (let round = 0; round < 12 && !(best && best.length <= limit); round++) {
        let lo = 20, hi = 90, fit = null;
        while (lo <= hi) {
          const q = Math.round((lo + hi) / 2);
          const buf = await render(file, fmt, q, scale, meta);
          if (buf.length <= limit) { fit = buf; lo = q + 1; } else { hi = q - 1; if (!best || buf.length < best.length) best = buf; }
        }
        if (fit) best = fit;
        scale *= 0.8;
      }
      if (best.length > limit) warning = `Could not reach ${targetKB} KB. This is the smallest version.`;
    }
  } else {
    best = await render(file, fmt, LEVEL_Q[level - 1], 1, meta);
    if (best.length >= before && outExt === ext) {
      best = fs.readFileSync(file);
      warning = 'This picture could not be made smaller.';
    }
  }
  const out = outPath(file, ' (compressed)', outExt);
  fs.writeFileSync(out, best);
  return { outputs: [out], before, after: best.length, warning };
}
