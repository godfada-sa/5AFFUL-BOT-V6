'use strict';
// The bot side of the dashboard and the plugin store, against a small pretend site.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

process.env.SAFFUL_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'safful-dash-'));
const FILE = path.join(process.env.SAFFUL_DATA, 'dashboard.json');
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');

const manifest = JSON.stringify({ manifestVersion: 1, id: 'demo-plug', version: '1.0.0', apiVersion: 1, name: 'Demo', description: 'A demo.', author: { name: 'T' }, permissions: ['chat.send'], commands: [{ name: 'demoplug', who: 'everyone', description: 'Demo' }] });
const code = "safful.command('demoplug', async (c) => c.reply('hi'));\n";
const row = { id: 'demo-plug', name: 'Demo', version: '1.0.0', description: 'A demo.', permissions: ['chat.send'], domains: [], commands: [], files: { entry: sha(code), manifest: sha(manifest) } };

const calls = []; // what the bot sent: { route, body, auth }
let next = () => ({ active: false, commands: [] }); // the answer to the next sync
const site = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', () => {
    const json = (o, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url === '/api/store') return json({ plugins: [row] });
    if (req.url === '/store/demo-plug/index.js') return res.end(code);
    if (req.url === '/store/demo-plug/safful-plugin.json') return res.end(manifest);
    const route = req.url.replace('/api/bot/', '');
    calls.push({ route, body: JSON.parse(raw || '{}'), auth: req.headers.authorization });
    if (route === 'link') return json({ token: 't'.repeat(43), minutes: 5 });
    if (route === 'sync') { try { return json(next()); } catch (err) { return json({ error: 'down' }, 503); } }
    if (route === 'unlink') return json({ ok: true });
    return json({}, 404);
  });
});

const dashboard = require('../core/dashboard');
const groups = require('../core/dashgroups');
const registry = require('../core/plugins/registry');
const sent = [];
const sock = {
  user: { id: '233000000001:3@s.whatsapp.net' },
  sendMessage: async (jid, m) => { sent.push(m); return {}; },
  groupFetchAllParticipating: async () => ({ a: { id: '111@g.us', subject: 'One', participants: [{ id: '233000000001@s.whatsapp.net', admin: 'admin' }] } }),
};
const until = async (fn) => { for (let i = 0; i < 100 && !fn(); i++) await new Promise((r) => setTimeout(r, 20)); assert.ok(fn()); };

test.before(async () => {
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  process.env.SAFFUL_SITE_URL = `http://127.0.0.1:${site.address().port}`;
});
test.after(() => {
  dashboard._halt();
  site.closeAllConnections();
  site.close();
  fs.rmSync(process.env.SAFFUL_DATA, { recursive: true, force: true });
});

test('nothing is sent and no key exists until the owner asks for the dashboard', () => {
  dashboard.attach(sock);
  assert.strictEqual(calls.length, 0);
  assert.ok(!fs.existsSync(FILE));
  assert.ok(!dashboard.isOpen());
});

test('a link starts listening, clicks are answered, and it stops when the visit is over', async () => {
  const answers = [{ active: true, commands: [{ id: 'c1', type: 'status', args: {} }, { id: 'c2', type: 'constructor', args: {} }] }, { active: false, commands: [] }];
  next = () => answers.shift() || { active: false, commands: [] };
  const r = await dashboard.link();
  assert.ok(r.ok);
  assert.match(r.url, /\/dashboard#t{43}$/);
  await until(() => !dashboard.isOpen());
  const syncs = calls.filter((c) => c.route === 'sync');
  assert.strictEqual(syncs.length, 2);
  assert.match(syncs[0].auth, /^Bearer [0-9a-f]{64}$/);
  const [a, b] = syncs[1].body.results;
  assert.ok(a.ok && a.data.version);
  assert.strictEqual(b.ok, false, 'names from the object prototype are not actions');
  assert.ok(!JSON.stringify(calls).includes('233000000001'), 'the phone number is never sent');
});

test('a site that keeps browsers signed in: the bot listens on, comes back after the site restarts, and stops after dashboard off', async () => {
  calls.length = 0;
  let looking = true;
  next = () => ({ active: looking, keep: true, commands: [] });
  const r = await dashboard.link();
  assert.ok(r.ok);
  // the link was opened a while ago: a real visit
  const fileNow = () => JSON.parse(fs.readFileSync(FILE, 'utf8'));
  await until(() => calls.filter((c) => c.route === 'sync').length >= 1);
  require('../core/dashboard')._openedAt(Date.now() - 10 * 60 * 1000);
  await until(() => fileNow().kept === true);
  looking = false; calls.length = 0;
  assert.ok(fileNow().until - Date.now() > 300 * 24 * 60 * 60 * 1000, 'listens for months, not 12 hours');
  await until(() => calls.filter((c) => c.route === 'sync').length >= 5);
  assert.ok(dashboard.isOpen(), 'nobody looking right now does not stop it');
  assert.strictEqual(calls.filter((c) => c.route === 'sync').at(-1).body.visit, true);
  // the site is gone for a while (a restart): the bot keeps trying instead of giving up
  dashboard._retry(5);
  next = () => { throw new Error('down'); };
  await new Promise((res) => setTimeout(res, 100));
  assert.ok(dashboard.isOpen());
  next = () => ({ active: false, keep: true, commands: [] });
  await dashboard.off();
  assert.ok(!dashboard.isOpen());
  assert.ok(!fs.existsSync(FILE), 'the key is gone, so every remembered browser is signed out');
});

test('an older site (no keep): the visit ends as before', async () => {
  calls.length = 0;
  next = () => ({ active: false, commands: [] });
  await dashboard.link();
  await until(() => !dashboard.isOpen());
  assert.ok(!JSON.parse(fs.readFileSync(FILE, 'utf8')).kept);
});

test('dashboard off throws the key away', async () => {
  const before = JSON.parse(fs.readFileSync(FILE, 'utf8')).key;
  assert.ok((await dashboard.off()).ok);
  assert.ok(!fs.existsSync(FILE));
  await dashboard.link();
  assert.notStrictEqual(JSON.parse(fs.readFileSync(FILE, 'utf8')).key, before);
  await dashboard.off();
});

test('only the owner gets a link, and never in a group', async () => {
  const cmd = require('../commands/dashboard');
  const said = [];
  const ctx = { sock, args: [], prefix: '.', reply: async (t) => said.push(t) };
  sent.length = 0;
  await cmd.run({ ...ctx, isRealOwner: false, isGroup: false });
  assert.strictEqual(sent.length, 0);
  await cmd.run({ ...ctx, isRealOwner: true, isGroup: true });
  assert.ok(sent[0].text.includes('/dashboard#'));
  assert.ok(!said.join(' ').includes('/dashboard#'));
  await dashboard.off();
});

test('settings are checked in the bot, and one bad value changes nothing', async () => {
  const set = (v) => dashboard.run({ id: '1', type: 'settings.set', args: { set: v } });
  const store = require('../whatsapp/store');
  const mode = store.getMode();
  const other = mode === 'public' ? 'private' : 'public';
  assert.strictEqual((await set({ mode: other, prefix: 'word' })).ok, false);
  assert.strictEqual(store.getMode(), mode);
  assert.ok((await set({ mode: other })).ok);
  assert.strictEqual(store.getMode(), other);
});

test('group settings: only known fields, no group id leaves the bot, strict ones are told to the owner', async () => {
  const list = (await dashboard.run({ id: '1', type: 'groups' })).data.list;
  assert.ok(!JSON.stringify(list).includes('111@g.us'));
  assert.strictEqual(list[0].botAdmin, true);
  const set = (v) => dashboard.run({ id: '1', type: 'group.set', args: { h: list[0].h, set: v } });
  assert.strictEqual((await set({ warnings: {} })).ok, false);
  assert.strictEqual((await set({ slowmode: 1 })).ok, false);
  sent.length = 0;
  const r = await set({ antilinkMode: 'kick' });
  assert.strictEqual(r.data.values.antilinkMode, 'kick');
  assert.match(sent[0].text, /links: kick/);
  for (const [k, f] of Object.entries(groups.FIELDS)) assert.notStrictEqual(groups.clean(f, r.data.values[k]), undefined, `${k} can be saved as it is`);
});

test('the store: a good plugin is downloaded, changed files or extra permissions are refused', async () => {
  const got = await registry.download('demo-plug', { botVersion: '9.0.0' });
  assert.ok(got.folder.startsWith(registry.stagingDir()));
  assert.ok(!fs.existsSync(path.join(process.env.SAFFUL_DATA, 'plugins', 'demo-plug')), 'nothing is installed yet');
  const good = row.files.entry;
  row.files.entry = '0'.repeat(64);
  await assert.rejects(registry.download('demo-plug'), { why: 'tampered' });
  row.files.entry = good;
  row.permissions = [];
  await assert.rejects(registry.download('demo-plug'), { why: 'tampered' });
  row.permissions = ['chat.send'];
  await assert.rejects(registry.download('../evil'), { why: 'unknown' });
  await assert.rejects(registry.download('not-there'), { why: 'unknown' });
});
