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

/**
 * Runs `fn` on each file and gathers the results. With `keepGoing`, a file that fails becomes a
 * warning and the others still run; it only throws if nothing was saved at all.
 */
export async function each(files, fn, send = () => {}, { keepGoing = false } = {}) {
  const out = { outputs: [], warnings: [], rows: [] };
  for (const [i, file] of files.entries()) {
    try {
      const r = await fn(file, (p) => send((i + Math.min(1, Math.max(0, p))) / files.length));
      out.outputs.push(...r.outputs);
      if (r.folder) out.folder = r.folder;
      if (r.warning) out.warnings.push(`${path.basename(file)}: ${r.warning}`);
      if (r.before != null) out.rows.push({ name: path.basename(file), before: r.before, after: r.after });
    } catch (e) {
      if (!keepGoing) throw e;
      if (files.length === 1) throw e;
      out.warnings.push(`${path.basename(file)}: ${e.message}`);
    }
    send((i + 1) / files.length);
  }
  if (keepGoing && files.length && !out.outputs.length) throw new Error(`None of the files could be converted. ${out.warnings[0]}`);
  return out;
}
