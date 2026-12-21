'use strict';
// The bot side of "sign in with my number", against a small pretend site.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

process.env.SAFFUL_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'safful-num-'));
const FILE = path.join(process.env.SAFFUL_DATA, 'dashboard.json');
const NUM = '233000000001';
const KEY = `v1.${NUM}.1700000000000.${'k'.repeat(43)}`;

const syncs = [];
let next = null; // (body) => answer
const idle = () => ({ active: false, listen: true, commands: [] });
const site = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', () => {
    const route = req.url.replace('/api/bot/', '');
    const body = JSON.parse(raw || '{}');
    let out = { ok: true };
    if (route === 'link') out = { token: 't'.repeat(43), minutes: 5 };
    if (route === 'sync') { syncs.push(body); out = next(body); }
    // the real site holds an idle request; a short wait keeps this from spinning
    setTimeout(() => { res.writeHead(out ? 200 : 500, { 'content-type': 'application/json' }); res.end(JSON.stringify(out || {})); }, 15);
  });
});

const dashboard = require('../core/dashboard');
const sent = [];
const sockOf = (key, id = `${NUM}:3@s.whatsapp.net`) => ({ user: { id }, authState: { creds: { saffulNumberKey: key } }, sendMessage: async (jid, m) => { sent.push(m.text); return {}; } });
const until = async (fn) => { for (let i = 0; i < 150 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(fn()); };
const reset = () => { dashboard._halt(); fs.rmSync(FILE, { force: true }); syncs.length = 0; sent.length = 0; next = idle; };

test.before(async () => {
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  process.env.SAFFUL_SITE_URL = `http://127.0.0.1:${site.address().port}`;
  dashboard._retry(20);
});
test.after(() => {
  dashboard._halt();
  site.closeAllConnections();
  site.close();
  fs.rmSync(process.env.SAFFUL_DATA, { recursive: true, force: true });
});

test('a login without a number key, or with the key of another number, stays silent', async () => {
  reset();
  for (const s of [sockOf(undefined), sockOf('nonsense'), sockOf(KEY, '233000000009:1@s.whatsapp.net')]) {
    dashboard.attach(s);
    assert.ok(!dashboard.isOpen());
    assert.strictEqual(dashboard.number(), 'nokey');
  }
  assert.strictEqual(syncs.length, 0);
});

test('with a key it stays connected, and sends the code to the owner only', async () => {
  reset();
  dashboard.attach(sockOf(KEY));
  await until(() => syncs.length > 2);
  assert.strictEqual(syncs[0].numberKey, KEY);
  assert.ok(dashboard.isOpen() && !dashboard.isVisiting());
  const answers = [{ active: true, listen: true, commands: [{ id: 'c1', type: 'signin.code', args: { code: '012345' } }] }];
  next = () => answers.shift() || { active: true, listen: true, commands: [] };
  await until(() => sent.length === 1);
  assert.match(sent[0], /012345/);
  assert.ok(dashboard.isVisiting());
  await until(() => syncs.some((s) => s.results[0] && s.results[0].id === 'c1' && s.results[0].ok));
  assert.ok(!JSON.stringify(syncs.map((s) => s.results)).includes('012345'));
});

test('before the owner was sent a link or a code, the site cannot make the bot do anything', async () => {
  reset();
  const store = require('../whatsapp/store');
  const mode = store.getMode();
  // asked again until the bot answers: a late request of the test before this one could take a single answer
  const order = { active: true, listen: true, commands: [{ id: 'x', type: 'settings.set', args: { set: { mode: mode === 'public' ? 'private' : 'public' } } }] };
  next = () => (syncs.some((x) => x.results[0]) ? idle() : order);
  dashboard.attach(sockOf(KEY));
  await until(() => syncs.some((s) => s.results[0]));
  assert.strictEqual(syncs.find((s) => s.results[0]).results[0].ok, false);
  assert.strictEqual(store.getMode(), mode);
});

test('bad codes are not sent, and a site cannot flood the owner', async () => {
  reset();
  dashboard.attach(sockOf(KEY));
  const code = (c) => dashboard.run({ id: '1', type: 'signin.code', args: { code: c } });
  for (const bad of ['12345', '1234567', 'hello!', 123456, undefined]) assert.strictEqual((await code(bad)).ok, false);
  for (let i = 0; i < 10; i++) await code('111111');
  assert.ok(sent.length <= 6);
});

test('it keeps trying when the site is down, and is back when the site is', async () => {
  reset();
  next = () => null;
  dashboard.attach(sockOf(KEY));
  await until(() => syncs.length > 2);
  next = idle;
  const n = syncs.length;
  await until(() => syncs.length > n + 2);
  assert.ok(dashboard.isOpen());
});

test('number off stops it, off closes everything, and on brings it back', async () => {
  reset();
  const s = sockOf(KEY);
  dashboard.attach(s);
  assert.strictEqual(dashboard.number(false), 'off');
  assert.ok(!dashboard.isOpen());
  dashboard.attach(s);
  assert.ok(!dashboard.isOpen(), 'it stays off after a restart');
  assert.strictEqual(dashboard.number(true), 'on');
  assert.ok(dashboard.isOpen());
  const key = JSON.parse(fs.readFileSync(FILE, 'utf8')).key;
  assert.deepStrictEqual(await dashboard.off(), { ok: true, had: true });
  assert.strictEqual(dashboard.number(), 'off');
  dashboard.attach(s);
  assert.ok(!dashboard.isOpen());
  assert.ok((await dashboard.link()).ok, 'a link still works');
  const now = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  assert.ok(now.numberOff && now.key && now.key !== key);
});

test('a link asked for while the bot only waits is not closed by an older answer', async () => {
  reset();
  dashboard.attach(sockOf(KEY));
  await until(() => syncs.length > 0);
  next = () => ({ active: true, listen: true, commands: [] });
  await dashboard.link();
  const n = syncs.length;
  await until(() => syncs.length > n + 3);
  assert.ok(dashboard.isVisiting());
});

test('the command explains what to do', async () => {
  reset();
  const said = [];
  const ask = (args) => require('../commands/dashboard').run({ sock: {}, args, prefix: '.', isRealOwner: true, isGroup: false, reply: async (t) => said.push(t) });
  dashboard.attach(sockOf(undefined));
  await ask(['number']);
  assert.match(said[0], /Link the number once more/);
  dashboard.attach(sockOf(KEY));
  await ask(['number']);
  assert.match(said[1], /You can sign in with your number/);
  await ask(['number', 'off']);
  assert.match(said[2], /is off/);
  await ask(['status']);
  assert.match(said[3], /number:\* off/);
});

test('a key the site refuses: the bot says so, and a reconnect or "number on" asks again at once', async () => {
  const keep = global.fetch; let asked = 0; let listen = false;
  global.fetch = async () => { asked += 1; if (listen && asked > 3) return new Promise(() => {}); return new Response(JSON.stringify({ active: false, listen, commands: [] }), { status: 200 }); };
  const wait = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); };
  try {
    dashboard._halt(); dashboard.number(true); dashboard._halt(); asked = 0;
    const key = `v1.${NUM}.1700000000000.${'A'.repeat(43)}`;
    dashboard.attach(sockOf(key)); await wait(() => dashboard.number() === 'refused');
    assert.strictEqual(dashboard.number(), 'refused'); assert.strictEqual(asked, 1, 'it does not knock all the time');
    dashboard.attach(sockOf(key)); await wait(() => asked === 2); assert.strictEqual(asked, 2, 'a reconnect asks again'); await new Promise((r) => setTimeout(r, 60));
    listen = true; dashboard.number(true); await wait(() => dashboard.number() === 'on');
    assert.strictEqual(dashboard.number(), 'on');
  } finally { dashboard._halt(); global.fetch = keep; }
});
