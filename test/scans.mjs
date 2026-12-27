// Scanner drafts on disk (core/scans.js). Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { openScans } from '../core/scans.js';

const ID = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';
const IMG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const fresh = () => fs.mkdtempSync(path.join(os.tmpdir(), 'neo-scans-'));
const draft = (id, name) => ({ id, meta: { id, name }, doc: { v: 1, pages: [] } });
const bytes = (n) => new Uint8Array(n).fill(7);

test('a draft and its images come back as saved', async () => {
  const root = fresh();
  const a = openScans(root);
  await a.put(draft(ID, 'one'));
  await a.putImage(ID, 'shot', IMG, bytes(50));
  const b = openScans(root);
  assert.deepEqual(await b.get(ID), draft(ID, 'one'));
  assert.deepEqual(new Uint8Array(await b.getImage(ID, 'shot', IMG)), bytes(50));
  assert.equal(await b.get(ID2), null);
});

test('list returns drafts with sizes and a total', async () => {
  const s = openScans(fresh());
  assert.deepEqual(await s.list(), { drafts: [], damaged: [], bytes: 0 });
  await s.put(draft(ID, 'one'));
  await s.put(draft(ID2, 'two'));
  await s.putImage(ID, 'page', IMG, bytes(5000));
  const r = await s.list();
  assert.deepEqual(r.drafts.map((d) => d.meta.name).sort(), ['one', 'two']);
  assert.ok(r.drafts.every((d) => d.bytes > 0 && !('doc' in d)));
  assert.ok(r.drafts.find((d) => d.id === ID).bytes >= 5000);
  assert.equal(r.bytes, r.drafts[0].bytes + r.drafts[1].bytes);
});

test('a broken draft.json falls back to the previous save', async () => {
  const s = openScans(fresh());
  await s.put(draft(ID, 'v1'));
  await s.put(draft(ID, 'v2'));
  const file = path.join(s.folder(ID), 'draft.json');
  fs.writeFileSync(file, '{');
  assert.equal((await s.get(ID)).meta.name, 'v1');
  // saving again must not put the broken file over the good backup
  await s.put(draft(ID, 'v3'));
  fs.writeFileSync(file, '{');
  assert.equal((await s.get(ID)).meta.name, 'v1');
});

test('a draft with both files broken is reported, not deleted', async () => {
  const s = openScans(fresh());
  await s.put(draft(ID, 'v1'));
  await s.put(draft(ID, 'v2'));
  for (const f of ['draft.json', 'draft.json.bak']) fs.writeFileSync(path.join(s.folder(ID), f), '');
  const r = await s.list();
  assert.deepEqual([r.drafts, r.damaged], [[], [ID]]);
  assert.ok(fs.existsSync(s.folder(ID)));
  await assert.rejects(s.get(ID), /could not be read/);
});

test('ids and kinds are checked', async () => {
  const s = openScans(fresh());
  await assert.rejects(s.get('../x'), /Invalid scan id/);
  await assert.rejects(s.put(draft('../x', 'x')), /Invalid scan id/);
  await assert.rejects(s.putImage(ID, 'evil', IMG, bytes(1)), /Invalid scan id/);
  await assert.rejects(s.putImage(ID, 'shot', IMG.toUpperCase(), bytes(1)), /Invalid scan id/);
  assert.throws(() => s.folder('..'), /Invalid scan id/);
});

test('remove deletes the folder; removing twice is fine', async () => {
  const s = openScans(fresh());
  await s.put(draft(ID, 'one'));
  await s.putImage(ID, 'thumb', IMG, bytes(5));
  await s.remove(ID);
  assert.ok(!fs.existsSync(s.folder(ID)));
  await s.remove(ID);
});

test('a missing image is null; removing a missing image is fine', async () => {
  const s = openScans(fresh());
  assert.equal(await s.getImage(ID, 'page', IMG), null);
  await s.removeImage(ID, 'page', IMG);
});

test('a failed image write leaves no partial file', async () => {
  const root = fresh();
  const rename = async () => { throw Object.assign(new Error('no space'), { code: 'ENOSPC' }); };
  const s = openScans(root, { fs: { ...fsp, rename } });
  await assert.rejects(s.putImage(ID, 'shot', IMG, bytes(9)), { code: 'ENOSPC' });
  assert.deepEqual(fs.readdirSync(path.join(root, ID, 'shots')), []);
});

test('a file briefly locked by another program is tried again', async () => {
  let calls = 0;
  const rename = async (a, b) => {
    if (++calls < 3) throw Object.assign(new Error('locked'), { code: 'EPERM' });
    return fsp.rename(a, b);
  };
  const s = openScans(fresh(), { fs: { ...fsp, rename } });
  await s.putImage(ID, 'shot', IMG, bytes(9));
  assert.equal((await s.getImage(ID, 'shot', IMG)).length, 9);
});
