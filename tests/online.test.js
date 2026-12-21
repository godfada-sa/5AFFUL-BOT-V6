'use strict';
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const store = require('../whatsapp/store');
const online = require('../core/online');

const sent = []; const out = [];
const sock = (o = {}) => ({ user: { id: '27899999999:1@s.whatsapp.net', name: 'APKFX' }, authState: { creds: { me: { id: '27899999999:1@s.whatsapp.net', name: 'APKFX' } } }, sendMessage: async (j, c) => { out.push({ j, t: c.text }); return {}; }, getUsername: async () => ({ username: 'apkfx' }), ...o });
const keep = global.fetch;
test.beforeEach(() => { sent.length = 0; out.length = 0; process.env.SAFFUL_SITE_URL = 'https://site.test'; delete online._data.data.name; delete online._data.data.told2; store.setAuto('shareOnline', 'name'); global.fetch = async (u, o) => { sent.push({ u, b: JSON.parse(o.body) }); return { ok: true, json: async () => ({ ok: true }) }; }; });
test.after(() => { global.fetch = keep; delete process.env.SAFFUL_SITE_URL; online._stop(); });
const tick = () => new Promise((r) => setTimeout(r, 10));

test('the owner is told first, once, and only the listed things are sent', async () => {
  online.attach(sock()); await tick();
  await online._beat();
  assert.strictEqual(out.length, 1); assert.match(out[0].t, /in touch with 5AFFUL/); assert.ok(out[0].t.length < 260 && !/shareonline/.test(out[0].t));
  assert.strictEqual(sent[0].u, 'https://site.test/api/bot/ping');
  assert.deepStrictEqual(Object.keys(sent[0].b).sort(), ['id', 'name', 'starts', 'up', 'username', 'version']);
  await online._beat();
  assert.strictEqual(out.length, 1, 'told once');
  assert.deepStrictEqual(Object.keys(sent[1].b).sort(), ['id', 'name', 'starts', 'up', 'username', 'version']);
  assert.deepStrictEqual([sent[1].b.name, sent[1].b.username], ['APKFX', 'apkfx']);
  assert.strictEqual(sent[0].b.id, sent[1].b.id); assert.ok(!JSON.stringify(sent).includes('27899999999'));
});

test('without the notice there is no name; a number as a name is left out', async () => {
  online.attach(sock({ sendMessage: async () => { throw new Error('offline'); } })); await tick();
  await online._beat(); assert.ok(!('name' in sent[0].b));
  online.attach(sock({ authState: { creds: { me: { name: '+27 89 999 9999' } } } })); await tick();
  delete online._data.data.name; await online._beat(); assert.notStrictEqual(sent[1].b.name, '+27 89 999 9999'); assert.ok(!/\d{6}/.test(sent[1].b.name));
});

test('count leaves the name out, off stops it and takes the bot off the list', async () => {
  online.attach(sock()); await tick();
  await online.setMode('count'); assert.deepStrictEqual(Object.keys(sent.at(-1).b).sort(), ['id', 'starts', 'up', 'version']);
  await online.setMode('off'); assert.strictEqual(sent.at(-1).b.gone, true);
  const n = sent.length; await online._beat(); assert.strictEqual(sent.length, n);
  await online.setMode('name'); assert.strictEqual(sent.at(-1).b.name, 'APKFX');
  const { HANDLERS } = require('../core/dashsettings');
  await HANDLERS['bot.set']({ set: { shareOnline: 'off' } }, { no: (t) => new Error(t), tell: async () => {}, sock: sock() });
  assert.strictEqual(online.mode(), 'off');
});

test('a site that is away never hurts the bot, and a closed connection sends nothing', async () => {
  global.fetch = async () => { throw new Error('down'); };
  online.attach(sock()); assert.strictEqual(await online._beat(), false);
  global.fetch = async (u, o) => { sent.push(o); return { ok: true }; };
  online.attach(sock({ ws: { isOpen: false } })); await online._beat(); assert.strictEqual(sent.length, 0);
});

test('a bot that was just linked has no name from WhatsApp: other places are asked, and the last one is kept', async () => {
  const names = require('../whatsapp/names');
  const bare = (name) => sock({ user: { id: '27899999999:1@s.whatsapp.net' }, authState: { creds: { me: { id: '27899999999:1@s.whatsapp.net', name } } } });
  online.attach(bare('~')); await online._beat(); assert.strictEqual(sent.at(-1).b.name, '');
  names.remember('27899999999@s.whatsapp.net', 'Ama Mensah'); await online._beat(); assert.strictEqual(sent.at(-1).b.name, 'Ama Mensah');
  online.attach(bare('Ama')); await online._beat(); assert.strictEqual(sent.at(-1).b.name, 'Ama');
  online.attach(bare(undefined)); await online._beat(); assert.strictEqual(sent.at(-1).b.name, 'Ama', 'kept over a restart');
});

test('the username is asked again when WhatsApp did not answer', async () => {
  let n = 0; const s = sock({ getUsername: async () => { n += 1; if (n === 1) throw new Error('busy'); return { username: 'apkfx' }; } });
  online.attach(s); await online._beat(); assert.strictEqual(sent.at(-1).b.username, '');
  await online._beat(); assert.strictEqual(sent.at(-1).b.username, 'apkfx'); await online._beat(); assert.strictEqual(n, 2);
});
