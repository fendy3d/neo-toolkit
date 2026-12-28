// The scanner's foot pedal: one photo per step, and the helper program behind it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { onePerStep, startPedal } from '../core/pedal.js';

test('a foot held down counts once; the next step counts again', () => {
  let now = 0;
  const isStep = onePerStep(() => now);
  const at = (t) => { now = t; return isStep(); };
  // the scanner repeats "pressed" about every 200 ms while the foot stays down
  assert.deepEqual([1000, 1200, 1400, 1600, 1800, 2000].map(at), [true, false, false, false, false, false]);
  assert.equal(at(2700), true);
  assert.equal(at(4700), true);
});

const helper = (body) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'neo-pedal-')), 'helper.mjs');
  fs.writeFileSync(file, body);
  return [process.execPath, [file]];
};
const until = async (ok) => {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(ok());
};

test('passes on ready, press and lost, also when lines arrive in pieces', async () => {
  const got = [];
  const [exe, args] = helper(`
    process.stdin.resume(); process.stdin.on('end', () => process.exit());
    const w = (s, t) => setTimeout(() => process.stdout.write(s), t);
    w('looking\\nrea', 0); w('dy\\r\\npre', 60); w('ss\\npress\\n', 120); w('lost\\n', 180);`);
  const stop = startPedal(exe, (what) => got.push(what), { args });
  await until(() => got.length >= 3);
  stop();
  assert.deepEqual(got, ['ready', 'press', 'lost']);
});

test('the helper ends when it is stopped, and nothing is passed on afterwards', async () => {
  const mark = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'neo-pedal-')), 'ended');
  const got = [];
  const [exe, args] = helper(`
    import fs from 'node:fs';
    process.stdin.resume(); process.stdin.on('end', () => { process.stdout.write('press\\n'); fs.writeFileSync(${JSON.stringify(mark)}, ''); process.exit(); });
    console.log('ready');`);
  const stop = startPedal(exe, (what) => got.push(what), { args });
  await until(() => got.length === 1);
  stop();
  await until(() => fs.existsSync(mark));
  assert.deepEqual(got, ['ready']);
});

test('a helper that crashes is started again', async () => {
  const got = [];
  const [exe, args] = helper(`console.log('ready'); setTimeout(() => process.exit(1), 50);`);
  const stop = startPedal(exe, (what) => got.push(what), { args, retryMs: 50 });
  await until(() => got.filter((g) => g === 'ready').length >= 2);
  stop();
  assert.deepEqual(got.slice(0, 3), ['ready', 'lost', 'ready']);
});

test('a missing helper is not an error: Space still works', async () => {
  const stop = startPedal(path.join(os.tmpdir(), 'no-such-pedal'), () => assert.fail('nothing to tell'));
  await new Promise((r) => setTimeout(r, 200));
  stop();
});
