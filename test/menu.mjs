// Checks the application menu: the app name is right and "Check for Updates…" is present.
import { _electron } from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import assert from 'node:assert/strict';

const root = path.join(import.meta.dirname, '..');
const env = { ...process.env, NEO_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'neo-menu-')) };
const app = await _electron.launch(process.env.NEO_EXE ? { executablePath: process.env.NEO_EXE, env } : { args: [root], env });
await app.firstWindow(); // the menu is built right after the window is created
const menu = await app.evaluate(({ Menu, app }) => ({
  name: app.name,
  items: Menu.getApplicationMenu().items.map((m) => ({ label: m.label, sub: m.submenu.items.map((i) => i.label) })),
}));
console.log(JSON.stringify(menu));
assert.equal(menu.name, 'Neo Toolkit');
const all = menu.items.flatMap((m) => m.sub);
assert.ok(all.includes('Check for Updates…'), 'Check for Updates… is in the menu');
assert.ok(all.includes('About Neo Toolkit'), 'About Neo Toolkit is in the menu');
// clicking it answers in a dialog (installed copy: up to date; development copy: updates are off)
const said = await app.evaluate(async ({ Menu, dialog }) => {
  let msg = '';
  dialog.showMessageBox = async (_w, o) => { msg = o.message; return { response: 0 }; };
  Menu.getApplicationMenu().items[0].submenu.items.find((i) => i.label === 'Check for Updates…').click();
  for (let i = 0; i < 60 && !msg; i++) await new Promise((r) => setTimeout(r, 500)); // a real check needs the network
  return msg;
});
console.log('dialog:', said);
assert.match(said, process.env.NEO_EXE ? /up to date/ : /Updates are off/);
await app.close();
console.log('menu ok');
