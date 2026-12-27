// Writes a scan the user exports: one PDF, one JPEG, or a folder of JPEGs. Pages arrive one at a time
// as finished JPEGs. A file appears under its real name only once it is complete.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';

/** A file or folder name that both Windows and macOS accept. */
export function safeName(base) {
  // eslint-disable-next-line no-control-regex
  const clean = String(base).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim().replace(/[. ]+$/, '');
  // Windows keeps these names for devices, with or without an extension
  return clean.replace(/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?=$|\.)/i, '$1_') || 'scan';
}

/** Makes and returns a new folder `parent/base`, or "base (2)" and so on if it exists. */
export function freshDir(parent, base) {
  for (let i = 1; ; i++) {
    const dir = path.join(parent, i === 1 ? base : `${base} (${i})`);
    try { fs.mkdirSync(dir); return dir; } catch (e) { if (e.code !== 'EEXIST') throw explain(e, base); }
  }
}

function explain(e, name) {
  const text = {
    ENOSPC: 'There is not enough space on that disk. Free some space or choose another place.',
    EROFS: `Could not save "${name}". That place is read-only. Choose another folder.`,
  };
  for (const c of ['EBUSY', 'EPERM', 'EACCES']) text[c] = `Could not save "${name}". Close it if it is open in another program, or choose another folder.`;
  if (!e.code) return e;
  return Object.assign(new Error(text[e.code] ?? `Could not save "${name}" there. Choose another folder.`), { code: e.code });
}

async function writeWhole(dest, bytes, rename) {
  const part = `${dest}.part`;
  try {
    await fsp.writeFile(part, bytes);
    await rename(part, dest);
  } catch (e) {
    await fsp.rm(part, { force: true }).catch(() => {});
    throw explain(e, path.basename(dest));
  }
  return { path: dest, name: path.basename(dest), bytes: bytes.length };
}

/** `spec` = { widthPt, heightPt, x, y, w, h }: the page and the image's place on it, y from the top. */
export function startPdf(dest, title, { rename = fsp.rename } = {}) {
  const ready = PDFDocument.create().then((doc) => { doc.setTitle(title); return doc; });
  return {
    async addPage(bytes, spec) {
      const doc = await ready;
      const image = await doc.embedJpg(bytes);
      const page = doc.addPage([spec.widthPt, spec.heightPt]);
      page.drawImage(image, { x: spec.x, y: spec.heightPt - spec.y - spec.h, width: spec.w, height: spec.h });
    },
    async finish() { return writeWhole(dest, await (await ready).save(), rename); },
    async cancel() {}, // nothing is on disk before finish
  };
}

export function startJpeg(dest, { rename = fsp.rename } = {}) {
  let page = null;
  return {
    async addPage(bytes) { page = bytes; },
    async finish() { return writeWhole(dest, page, rename); },
    async cancel() {},
  };
}

/** `dir` is a new folder made by freshDir. */
export function startJpegFolder(dir, base) {
  const files = [];
  let total = 0;
  return {
    async addPage(bytes) {
      const file = path.join(dir, `${base}-${String(files.length + 1).padStart(3, '0')}.jpg`);
      files.push(file);
      total += (await writeWhole(file, bytes, fsp.rename)).bytes;
    },
    async finish() { return { path: dir, name: path.basename(dir), bytes: total }; },
    async cancel() {
      for (const f of files) await fsp.rm(f, { force: true });
      await fsp.rmdir(dir).catch(() => {}); // stays if the user put something in it meanwhile
    },
  };
}
