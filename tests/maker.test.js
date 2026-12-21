'use strict';
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const store = require('../whatsapp/store');
const maker = require('../core/maker');
const online = require('../core/online');
const updater = require('../core/updater');
const watch = require('../whatsapp/updatewatch');

const HOUR = 3600000;
const V = require('../package.json').version;
const next = V.replace(/\d+$/, (n) => Number(n) + 1);
const out = []; const sent = [];
const sock = { user: { id: '27899999999:1@s.whatsapp.net', name: 'APKFX' }, sendMessage: async (j, c) => { out.push(c.text); return {}; } };
const keep = { fetch: global.fetch, latest: updater.getLatest, apply: updater.applyUpdate, check: watch.check };
let answer = {};
test.beforeEach(() => {
  out.length = 0; sent.length = 0; answer = {}; maker._reset();
  for (const k of Object.keys(maker._data.data)) delete maker._data.data[k];
  for (const k of ['usage', 'news', 'pause']) maker.setSwitch(k, true);
  store.setAuto('shareOnline', 'name'); store.setAutoUpdate(true);
  process.env.SAFFUL_SITE_URL = 'https://site.test';
  online._data.data.told2 = 1; online._data.data.told = 1;
  global.fetch = async (u, o) => { sent.push(JSON.parse(o.body)); return { ok: true, json: async () => answer }; };
});
test.after(() => { global.fetch = keep.fetch; updater.getLatest = keep.latest; updater.applyUpdate = keep.apply; watch.check = keep.check; online._stop(); delete process.env.SAFFUL_SITE_URL; });

test('nothing the site says is followed before the owner was told', async () => {
  delete online._data.data.told2;
  answer = { pause: [{ name: 'song', why: '' }], news: { id: 5, text: 'hello' } };
  online.attach({ ...sock, sendMessage: async () => { throw new Error('offline'); } });
  await online._beat();
  assert.strictEqual(maker.paused('song'), null); assert.ok(!('up' in sent[0]) && !('used' in sent[0]));
  online.attach(sock); await online._beat();
  assert.match(out[0], /start an update at once/); assert.ok(maker.paused('song')); assert.match(out[1], /hello/);
});

test('command counts: numbers only, an hour after the notice, sent once, plugins never, and off means off', async () => {
  online.attach(sock);
  maker.ran({ name: 'song' }, 'ok'); maker.ran({ name: 'song' }, 'fail'); maker.ran({ name: 'mine', pluginId: 'x' }, 'ok');
  online._data.data.told2 = Date.now(); await online._beat(); assert.ok(!('used' in sent[0]));
  online._data.data.told2 = 1; await online._beat(); assert.deepStrictEqual(sent[1].used, { song: [2, 1] });
  await online._beat(); assert.ok(!('used' in sent[2]));
  maker.ran({ name: 'song' }, 'ok'); global.fetch = async () => ({ ok: false });
  await online._beat(); assert.deepStrictEqual(maker.report({ withUsage: true }).used, { song: [1, 0] }, 'a lost signal loses nothing');
  maker.setSwitch('usage', false); maker.ran({ name: 'song' }, 'ok'); assert.ok(!('used' in maker.report({ withUsage: true })));
});

test('a paused command rests; vital ones never do, the owner can switch it off, and it ends without the site', async () => {
  await maker.follow(sock, { pause: [{ name: 'song', why: 'YouTube changed' }, { name: 'update' }, { name: '../x' }] });
  assert.strictEqual(maker.paused('song').why, 'YouTube changed');
  assert.strictEqual(maker.paused('update'), null); assert.strictEqual(maker.paused('menu'), null);
  await maker.follow(sock, {}); assert.ok(maker.paused('song'), 'no word about it changes nothing');
  maker.setSwitch('pause', false); assert.strictEqual(maker.paused('song'), null); maker.setSwitch('pause', true);
  maker._data.data.pauseAt = Date.now() - 25 * HOUR; assert.strictEqual(maker.paused('song'), null);
  await maker.follow(sock, { pause: [] }); assert.strictEqual(maker.paused('song'), null);
});

test('news: once, to the owner, not more than one an hour, and off means off', async () => {
  await maker.follow(sock, { news: { id: 5, text: 'one' } }); await maker.follow(sock, { news: { id: 5, text: 'one' } });
  await maker.follow(sock, { news: { id: 6, text: 'two' } }); assert.strictEqual(out.length, 1);
  maker._data.data.newsAt = 1; await maker.follow(sock, { news: { id: 6, text: 'two' } }); assert.match(out[1], /two/);
  assert.strictEqual(maker.report({}).news, 6);
  maker._data.data.newsAt = 1; maker.setSwitch('news', false); await maker.follow(sock, { news: { id: 7, text: 'x' } }); assert.strictEqual(out.length, 2);
});

test('update: only the version that GitHub has, only newer, only with auto-update on', async () => {
  let applied = 0; let restarts = 0; const go = () => { restarts += 1; };
  const info = { ok: true, available: true, latest: next, current: V, notes: '' };
  updater.getLatest = async () => info; updater.applyUpdate = async () => { applied += 1; return { version: next, files: 1 }; };
  assert.strictEqual(await maker.update(sock, '99.0.0', go), 'no'); assert.strictEqual(await maker.update(sock, '0.0.1', go), 'no');
  assert.strictEqual(await maker.update(sock, 'https://evil/x.zip', go), 'no'); assert.strictEqual(applied, 0);
  store.setAutoUpdate(false); let asked = 0; watch.check = async () => { asked += 1; };
  assert.strictEqual(await maker.update(sock, next, go), 'told'); assert.deepStrictEqual([asked, applied], [1, 0]); assert.strictEqual(maker.report({}).up, 'ask');
  store.setAutoUpdate(true); process.env.SAFFUL_NO_UPDATE = '1'; assert.strictEqual(await maker.update(sock, next, go), 'no'); assert.strictEqual(maker.report({}).up, 'shared'); delete process.env.SAFFUL_NO_UPDATE;
  assert.strictEqual(await maker.update(sock, next, go), 'done'); assert.deepStrictEqual([applied, restarts], [1, 1]);
  require('../core/bootnote').clear();
});

test('an update that fails is reported, and tried three times at most', async () => {
  let n = 0; updater.getLatest = async () => ({ ok: true, available: true, latest: next, current: V }); updater.applyUpdate = async () => { n += 1; throw new Error('disk full'); };
  for (let i = 0; i < 5; i++) { await maker.update(sock, next); if (maker._data.data.tries) maker._data.data.tries.at = 1; }
  assert.strictEqual(n, 3); assert.deepStrictEqual(maker.report({}).fail, { to: next, why: 'failed' });
  await maker.update(sock, next); assert.strictEqual(n, 3);
});

test('restarts within the hour are counted, a reconnect is not a restart', () => {
  maker.report({}); assert.strictEqual(maker.report({}).starts, 1);
  maker._reset(); assert.strictEqual(maker.report({}).starts, 2);
  maker._data.data.starts = [1]; assert.strictEqual(maker.report({}).starts, 0);
});

test('the switches work in the chat and in the dashboard', async () => {
  const cmd = require('../commands/shareonline'); const said = [];
  const run = (...a) => cmd.run({ args: a, prefix: '.', reply: async (t) => said.push(t) });
  await run('news', 'off'); assert.strictEqual(maker.on('news'), false); await run('news', 'on'); assert.strictEqual(maker.on('news'), true);
  await run(); assert.match(said.at(-1), /usage/);
  const { HANDLERS } = require('../core/dashsettings');
  await HANDLERS['bot.set']({ set: { makerPause: false } }, { no: (t) => new Error(t), tell: async () => {}, sock });
  assert.strictEqual(maker.on('pause'), false);
});
