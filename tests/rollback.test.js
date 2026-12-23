'use strict';
const { dir: tmp } = require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const rollback = require('../core/rollback');
const paths = require('../core/paths');
const maker = require('../core/maker');
const updater = require('../core/updater');
const store = require('../whatsapp/store');

const ROOT = path.join(__dirname, '..');
const V = require('../package.json').version;
const next = V.replace(/\d+$/, (n) => Number(n) + 1);
let n = 0;
function fresh() {
  const root = path.join(tmp, `rb${n++}`); const rb = path.join(root, 'data', 'rollback');
  fs.mkdirSync(path.join(rb, 'files'), { recursive: true });
  fs.writeFileSync(path.join(root, 'a.js'), 'new'); fs.writeFileSync(path.join(root, 'b.js'), 'added'); fs.writeFileSync(path.join(rb, 'files', 'a.js'), 'old');
  fs.writeFileSync(path.join(rb, 'manifest.json'), JSON.stringify({ from: V, to: next, created: ['b.js'] })); fs.writeFileSync(path.join(rb, 'pending'), String(Date.now()));
  return { root, rb, has: (f) => fs.existsSync(path.join(rb, f)), a: () => fs.readFileSync(path.join(root, 'a.js'), 'utf8') };
}

test('a new version gets a second start, and only then the old one comes back', () => {
  const r = fresh();
  assert.strictEqual(rollback.stopped(r.root, 1, null), 'again'); assert.strictEqual(r.a(), 'new'); assert.strictEqual(rollback.skipped(r.root), '');
  assert.strictEqual(rollback.stopped(r.root, null, 'SIGKILL'), 'back'); assert.strictEqual(r.a(), 'old'); assert.ok(!fs.existsSync(path.join(r.root, 'b.js')));
  assert.strictEqual(rollback.skipped(r.root), next); assert.match(rollback.why(r.root), /memory/);
  assert.strictEqual(rollback.stopped(r.root, 1, null), '', 'the old version is not rolled back');
  rollback.good(r.root); assert.match(rollback.why(r.root), /memory/, 'the reason stays while the version is skipped');
});

test('a second start that works ends it, and an old update is left alone', () => {
  const r = fresh(); rollback.stopped(r.root, 1, null); rollback.good(r.root); assert.ok(!r.has('pending') && !r.has('second') && !r.has('crash.json'));
  const o = fresh(); fs.writeFileSync(path.join(o.rb, 'pending'), String(Date.now() - 11 * 60000)); assert.strictEqual(rollback.stopped(o.root, 1, null), ''); assert.strictEqual(o.a(), 'new');
});

test('the reason never holds free text', () => {
  const err = (E, m, at) => Object.assign(new E(m), { stack: `x\n    at f (${path.join(ROOT, at || 'core/x.js')}:12:3)` });
  assert.strictEqual(rollback.explain(err(TypeError, 'a.b is not a function'), ROOT), 'TypeError: a.b is not a function at core/x.js:12');
  assert.strictEqual(rollback.explain(err(Error, `Cannot find module '${path.join(ROOT, 'core', 'gone.js')}'`), ROOT), "Error: Cannot find module 'core/gone.js' at core/x.js:12");
  for (const m of ['Bad login 27821234567', "Unexpected token 'h', \"hi mom\" is not valid JSON", "Cannot find module 'C:\\Users\\jane\\x'", "Cannot find module '/home/jane/x'"]) assert.strictEqual(rollback.explain(err(Error, m), ROOT), 'Error at core/x.js:12');
  assert.strictEqual(rollback.explain('secret words', ROOT), 'Unknown error');
});

test('try again: only with a new number, once, and never with auto-update off', async () => {
  const r = fresh(); rollback.stopped(r.root, 1, null); rollback.stopped(r.root, 1, null);
  const keep = [paths.ROOT, updater.getLatest, updater.applyUpdate]; paths.ROOT = r.root; let got = 0;
  updater.getLatest = async () => ({ ok: true, available: true, latest: next, current: V }); updater.applyUpdate = async () => { got += 1; throw new Error('/home/jane is full'); };
  try {
    store.setAutoUpdate(true);
    const rep = maker.report({ withUsage: true }); assert.deepStrictEqual([rep.again, rep.fail], [0, { to: next, why: 'crash', note: 'Stopped with code 1' }]); assert.ok(!maker.report({}).fail.note, 'not before the owner was told');
    assert.strictEqual(await maker.update({}, next), 'no');
    store.setAutoUpdate(false); const w = require('../whatsapp/updatewatch'); const check = w.check; w.check = async () => {}; assert.strictEqual(await maker.update({}, next, undefined, 7), 'told'); w.check = check; assert.strictEqual(rollback.skipped(r.root), next); store.setAutoUpdate(true);
    await maker.follow({}, { update: next, again: 7 }); assert.strictEqual(got, 1);
    const after = maker.report({ withUsage: true }); assert.strictEqual(after.again, 7); assert.strictEqual(after.fail.why, 'failed'); assert.ok(!/jane/.test(after.fail.note));
    fs.writeFileSync(path.join(r.rb, 'skip-version'), next); await maker.follow({}, { update: next, again: 7 }); assert.strictEqual(got, 1, 'the same number does nothing');
  } finally { [paths.ROOT, updater.getLatest, updater.applyUpdate] = keep; }
});

// the real supervisor with a bot that cannot load
test('the supervisor starts a broken version twice, goes back, and knows why', { timeout: 60000 }, async () => {
  const dir = path.join(tmp, 'sup'); const rb = path.join(dir, 'data', 'rollback'); fs.mkdirSync(path.join(rb, 'files', 'core'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'supervisor.js'), path.join(dir, 'index.js')); for (const f of ['launcher.js', 'package.json']) fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  fs.cpSync(path.join(ROOT, 'core'), path.join(dir, 'core'), { recursive: true }); fs.writeFileSync(path.join(dir, 'core', 'integrity.js'), 'module.exports = { enforce() {} };\n');
  fs.writeFileSync(path.join(dir, 'core', 'boot.js'), "console.log('NEW'); require('./gone');\n");
  fs.writeFileSync(path.join(rb, 'files', 'core', 'boot.js'), "exports.start = async () => { console.log('OLD'); setInterval(() => {}, 1000); process.on('SIGTERM', () => process.exit(0)); };\n");
  fs.writeFileSync(path.join(rb, 'manifest.json'), JSON.stringify({ from: V, to: next, created: [] })); fs.writeFileSync(path.join(rb, 'pending'), String(Date.now()));
  const child = spawn(process.execPath, ['index.js'], { cwd: dir, env: { PATH: process.env.PATH, SAFFUL_DATA: '' } }); let out = ''; child.stdout.on('data', (d) => (out += d)); child.stderr.on('data', (d) => (out += d));
  try {
    const t = Date.now(); while (!/^OLD/m.test(out)) { if (Date.now() - t > 40000) throw new Error(out); await new Promise((r) => setTimeout(r, 100)); }
    assert.strictEqual(out.match(/^NEW/gm).length, 2); assert.match(rollback.why(dir), /MODULE_NOT_FOUND: Cannot find module '\.\/gone' at core\/boot\.js:1/); assert.strictEqual(rollback.skipped(dir), next);
  } finally { const gone = new Promise((r) => child.once('exit', r)); child.kill(); await gone; await new Promise((r) => setTimeout(r, 1500)); }
});
