require('./_setup');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
// runs a piece of code in a fresh bot, because this process has loaded packages of its own
function inFreshBot(code) {
  const r = spawnSync(process.execPath, ['-e', `
    require('./tests/_setup');
    const Module = require('module');
    const real = Module._load; const asked = new Set(); // packages the bot's own files ask for
    const outside = (name, parent) => !/^(\\.|node:)/.test(name) && !path.isAbsolute(name) && !Module.builtinModules.includes(name) && !String(parent && parent.filename).includes('node_modules');
    const path = require('path');
    Module._load = function (name, parent, ...rest) { if (outside(name, parent)) asked.add(name); return real.call(this, name, parent, ...rest); };
    const log = console.log; console.log = () => {}; console.error = () => {};
    ${code}
    log('RESULT ' + JSON.stringify(result)); process.exit(0);
  `], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: '' } });
  const line = r.stdout.split('\n').find((l) => l.startsWith('RESULT '));
  assert.ok(line, r.stderr || r.stdout);
  return JSON.parse(line.slice(7));
}

test('a start loads only the packages every bot needs', () => {
  const r = inFreshBot(`
    const h = require('./whatsapp/handler'); require('./whatsapp/connection'); require('./core/boot'); require('./core/qrconsole');
    const result = { asked: [...asked], commands: h.commandList.length, errors: h.diag.loadErrors };`);
  assert.deepStrictEqual(r.asked, ['pino'], 'load a package inside the function that uses it, not at the top of the file');
  assert.deepStrictEqual(r.errors, []);
  assert.ok(r.commands > 400);
});

test('a package that is not installed is still noticed at start, and only its own commands are missing', () => {
  const r = inFreshBot(`
    const find = Module._resolveFilename;
    Module._resolveFilename = function (name, ...rest) { if (/^(pdf-lib|cheerio)/.test(name)) throw Object.assign(new Error("Cannot find module '" + name + "'"), { code: 'MODULE_NOT_FOUND' }); return find.call(this, name, ...rest); };
    const h = require('./whatsapp/handler');
    const has = (n) => h.commandList.some((c) => c.name === n);
    const result = { errors: h.diag.loadErrors, pdf: has('mergepdf'), live: has('live'), menu: has('menu') };`);
  assert.deepStrictEqual(r.errors, ["pdftools.js: Cannot find module 'pdf-lib'", "sports.js: Cannot find module 'cheerio/slim'"]);
  assert.deepStrictEqual([r.pdf, r.live, r.menu], [false, false, true]);
});

test('the top scorers and the QR code work when they are loaded late', async () => {
  const real = globalThis.fetch;
  const row = (n, name, team, p, g) => `<tr><td>${n}</td><td><a>${name}</a></td><td>${team}</td><td>${p}</td><td>${g}</td></tr>`;
  const table = (rows) => `<div class="Table"><table class="top-score-table"><thead><tr><th>RK</th></tr></thead><tbody>${rows}</tbody></table></div>`;
  globalThis.fetch = async () => new Response(`<!doctype html><html><body>${table(row(1, 'Ama &amp; Co', 'Ajax', 12, 14) + row(2, 'Kofi', 'PSV', 11, 9) + '<tr><td colspan="5">ad</td></tr>')}</body></html>`);
  try {
    assert.deepStrictEqual(await require('../commands/sports').espnScorers('ned.1'), [
      { name: 'Ama & Co', team: 'Ajax', appearances: 12, goals: 14 },
      { name: 'Kofi', team: 'PSV', appearances: 11, goals: 9 },
    ]);
  } finally {
    globalThis.fetch = real;
  }
  const write = process.stdout.write;
  let shown = '';
  process.stdout.write = (s) => { shown += s; return true; };
  try {
    await require('../core/qrconsole').printQr('https://example.com/a-test');
  } finally {
    process.stdout.write = write;
  }
  assert.ok((shown.match(/[█▀▄]/g) || []).length > 200, 'the QR code is drawn');
});
