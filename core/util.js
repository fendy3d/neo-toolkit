import fs from 'node:fs';
import path from 'node:path';

/** A path next to `src` named "<name><suffix><ext>" that does not exist yet. Originals are never overwritten. */
export function outPath(src, suffix, ext) {
  const dir = path.dirname(src);
  const base = path.basename(src, path.extname(src));
  const e = ext ?? path.extname(src);
  let p = path.join(dir, `${base}${suffix}${e}`);
  for (let i = 2; fs.existsSync(p); i++) p = path.join(dir, `${base}${suffix} (${i})${e}`);
  return p;
}

/** A new folder next to `src` named "<name><suffix>". */
export function outDir(src, suffix) {
  const dir = path.dirname(src);
  const base = path.basename(src, path.extname(src));
  let p = path.join(dir, `${base}${suffix}`);
  for (let i = 2; fs.existsSync(p); i++) p = path.join(dir, `${base}${suffix} (${i})`);
  fs.mkdirSync(p, { recursive: true });
  return p;
}

export const sizeOf = (p) => fs.statSync(p).size;
