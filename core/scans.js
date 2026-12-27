// The scanner's drafts, as ordinary files:
//   <root>/<draftId>/draft.json       name, settings and page list
//   <root>/<draftId>/draft.json.bak   the version before the last save
//   <root>/<draftId>/shots|pages|thumbs/<id>.jpg
// These are the only copy of a scan, so every file is written whole under a temporary name and then
// renamed, and nothing here is ever removed unless the caller asks for it.
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FOLDERS = { shot: 'shots', page: 'pages', thumb: 'thumbs' };
const DRAFT = 'draft.json';
const BACKUP = 'draft.json.bak';
// a virus scanner on Windows can hold a new file for a moment
const LOCKED = new Set(['EPERM', 'EBUSY', 'EACCES']);

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checkId = (id) => { if (typeof id !== 'string' || !ID.test(id)) throw new Error('Invalid scan id'); return id; };

export function openScans(root, { fs = fsp } = {}) {
  const folder = (id) => path.join(root, checkId(id));
  const imagePath = (draftId, kind, id) => {
    if (!Object.hasOwn(FOLDERS, kind)) throw new Error('Invalid scan id');
    return path.join(folder(draftId), FOLDERS[kind], `${checkId(id)}.jpg`);
  };

  async function write(file, data) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(tmp, data, { flush: true });
      for (let attempt = 1; ; attempt++) {
        try { await fs.rename(tmp, file); return; } catch (e) {
          if (!LOCKED.has(e.code) || attempt > 5) throw e;
          await wait(50);
        }
      }
    } catch (e) {
      await fs.rm(tmp, { force: true }).catch(() => {});
      throw e;
    }
  }

  /** The file's bytes, or null when it is not there. */
  async function read(file) {
    try { return await fs.readFile(file); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  }

  /** `text: null` = no such file; `draft: null` = there is a file, but it is broken. */
  async function readDraft(file) {
    const text = await read(file);
    if (text === null) return { text, draft: null };
    try {
      const d = JSON.parse(text);
      return { text, draft: d && d.id && d.meta && d.doc ? d : null };
    } catch { return { text, draft: null }; }
  }

  async function get(id) {
    const dir = folder(id);
    const main = await readDraft(path.join(dir, DRAFT));
    if (main.draft) return main.draft;
    const backup = await readDraft(path.join(dir, BACKUP));
    if (backup.draft) return backup.draft;
    if (main.text === null && backup.text === null) return null;
    throw new Error('This draft could not be read.');
  }

  async function sizeOf(dir) {
    let total = 0;
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      total += e.isDirectory() ? await sizeOf(p) : (await fs.stat(p).catch(() => ({ size: 0 }))).size;
    }
    return total;
  }

  return {
    folder,
    get,

    async list() {
      const out = { drafts: [], damaged: [], bytes: 0 };
      let names;
      try { names = await fs.readdir(root); } catch (e) { if (e.code === 'ENOENT') return out; throw e; }
      for (const id of names.filter((n) => ID.test(n))) {
        try {
          const d = await get(id);
          if (!d) continue; // a removal that was interrupted
          const bytes = await sizeOf(folder(id));
          out.drafts.push({ id, meta: d.meta, bytes });
          out.bytes += bytes;
        } catch { out.damaged.push(id); }
      }
      return out;
    },

    async put({ id, meta, doc }) {
      const file = path.join(folder(id), DRAFT);
      const before = await readDraft(file);
      if (before.draft) await write(path.join(folder(id), BACKUP), before.text); // never back up a broken file
      await write(file, JSON.stringify({ id, meta, doc }));
    },

    async remove(id) {
      const dir = folder(id);
      // the draft itself first: if this is interrupted, the draft is gone rather than half there
      for (const f of [BACKUP, DRAFT]) await fs.rm(path.join(dir, f), { force: true });
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },

    async getImage(draftId, kind, id) { return read(imagePath(draftId, kind, id)); },
    async putImage(draftId, kind, id, bytes) { await write(imagePath(draftId, kind, id), bytes); },
    async removeImage(draftId, kind, id) { await fs.rm(imagePath(draftId, kind, id), { force: true }); },
  };
}
