'use strict';
// The Settings page of the dashboard: every setting saves like its command, and bad values change nothing.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.SAFFUL_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'safful-set-'));
const dashboard = require('../core/dashboard');
const { FIELDS, values } = require('../core/dashsettings');
const store = require('../whatsapp/store');
const clock = require('../core/clock');

const sent = [];
const presence = [];
const sock = {
  user: { id: '233000000001:3@s.whatsapp.net' },
  sendMessage: async (jid, m) => { sent.push(m.text); return {}; },
  sendPresenceUpdate: async (p) => { presence.push(p); },
  updateProfileStatus: async () => {},
};
const set = (v) => dashboard.run({ id: '1', type: 'bot.set', args: { set: v } });
const ok = async (v) => { const r = await set(v); assert.ok(r.ok, `${JSON.stringify(v)}: ${r.error}`); return r.data.values; };

test.before(() => dashboard.attach(sock));
test.after(async () => {
  await set({ online: false, bioOn: false });
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(process.env.SAFFUL_DATA, { recursive: true, force: true, maxRetries: 3 });
});

test('what the site gets is plain data, without keys, numbers or chats', async () => {
  store.setApiKey('gemini', 'very-secret-key');
  store.addSudo('233000000077');
  const r = await dashboard.run({ id: '1', type: 'bot.get' });
  const text = JSON.stringify(r);
  assert.ok(r.ok);
  assert.ok(!/very-secret-key|2330000000/.test(text));
  assert.deepStrictEqual(Object.keys(JSON.parse(text).data.values).sort(), Object.keys(FIELDS).sort());
});

test('every setting can be saved as it is, and every option can be chosen', async () => {
  for (const [k, f] of Object.entries(FIELDS)) {
    const now = values()[k];
    assert.notStrictEqual(now, undefined, k);
    await ok({ [k]: now });
    assert.deepStrictEqual(values()[k], now, `${k} stays the same`);
    for (const v of f.type === 'select' ? f.options : f.type === 'toggle' ? [true, false] : []) assert.strictEqual((await ok({ [k]: v }))[k], v, `${k}=${v}`);
    if (f.names) for (const o of f.options) assert.ok(f.names[o], `${k}: ${o} has a name`);
    await ok({ [k]: now });
  }
});

test('settings land where the commands keep them', async () => {
  await ok({ statusView: '5', onceSave: 'dm', statusEmojis: '🔥 😂🔥', statusLimit: 0, showTyping: 'recording', strangers: 'warn', delcmd: 'all', delcmdReply: false, menuTitle: ' MY BOT ', bioText: 'hi {time}', reactEmojis: '👍' });
  const s = store.statusCfg();
  assert.deepStrictEqual([s.view, s.viewDelayMin, s.emojis, s.emojisSet, s.dailyLikeLimit], [true, 5, ['🔥', '😂'], true, 0]);
  assert.deepStrictEqual([store.getAuto('typing'), store.getAuto('recording'), store.getAuto('pm')], [false, true, 'warn']);
  assert.deepStrictEqual([store.getAuto('delcmd'), store.getAuto('delcmdReply')], ['all', false]);
  assert.deepStrictEqual(store.getAuto('menu'), { title: 'MY BOT' });
  assert.strictEqual(store.getAuto('bio').text, 'hi {time}');
  await ok({ statusEmojis: '', menuTitle: '', greeting: 'Hi @user', region: 'Ghana' });
  assert.ok(store.statusCfg().emojis.length > 10 && !store.statusCfg().emojisSet);
  assert.deepStrictEqual(store.getAuto('menu'), {});
  assert.strictEqual(store.getGreet(), 'Hi @user');
  assert.strictEqual(clock.zone(), 'Africa/Accra');
});

test('chats chosen for reactions are kept', async () => {
  store.setAuto('react', { on: false, emojis: [], scope: 'selected', chats: ['1@g.us'], people: ['5'] });
  await ok({ reactOn: true });
  assert.deepStrictEqual(store.getAuto('react').chats, ['1@g.us']);
  assert.deepStrictEqual(store.getAuto('react').people, ['5']);
});

test('one bad value and nothing is changed', async () => {
  const before = values();
  for (const bad of [{ statusLimit: 9999 }, { statusView: '11' }, { onceText: 'x' }, { strangers: 'kick' }, { statusView: 'yes' }, { statusEmojis: 'abc' }, { reactEmojis: '😀😁😂🤣😃😄😅😆😉😊😋😎😍' }, { region: 'Nowhere land' }, { menuTitle: 'x'.repeat(41) },
    { greeting: null }, { statusDelayMin: 50, statusDelayMax: 10 }, { apikeys: {} }, { constructor: 1 }, { toString: true }, {}]) {
    const r = await set({ guard: !before.guard, ...bad });
    if (Object.keys(bad).length) assert.strictEqual(r.ok, false, JSON.stringify(bad));
    else await ok({ guard: before.guard });
    assert.deepStrictEqual(values(), before);
  }
  assert.strictEqual((await set({})).ok, false);
});

test('the owner is told about sensitive changes, once, and only when something changed', async () => {
  await ok({ maintenance: false, strangers: 'off' });
  sent.length = 0;
  await ok({ maintenance: true, strangers: 'block', guard: true });
  assert.strictEqual(sent.length, 1);
  assert.match(sent[0], /Maintenance:\* on/);
  assert.match(sent[0], /Warn, then block/);
  await ok({ maintenance: true, statusLike: true });
  assert.strictEqual(sent.length, 1);
  await ok({ maintenance: false });
});

test('always online takes effect at once', async () => {
  await ok({ online: false });
  presence.length = 0;
  await ok({ online: true });
  assert.strictEqual(presence.at(-1), 'available');
  await ok({ online: false });
  assert.strictEqual(presence.at(-1), 'unavailable');
});

test('deleted messages: the dashboard switch is the antidelete setting, off at first', async () => {
  assert.strictEqual(FIELDS.delSave.type, 'toggle'); assert.strictEqual(values().delSave, false);
  assert.strictEqual((await ok({ delSave: true })).delSave, true); assert.strictEqual(store.watchCfg('delete').mode, 'all');
  store.updateWatch('delete', (w) => { w.mode = 'group'; }); await ok({ delSave: true });
  assert.strictEqual(store.watchCfg('delete').mode, 'group', 'a choice made with the command is kept');
  await ok({ delSave: false }); assert.strictEqual(store.watchCfg('delete').mode, 'off');
});

test('the 5AFFUL signal, counts, news and pauses are not on the dashboard, and are on by default', () => {
  for (const k of ['shareOnline', 'makerUsage', 'makerNews', 'makerPause']) assert.ok(!FIELDS[k], k);
  const maker = require('../core/maker'); assert.ok(maker.on('usage') && maker.on('news') && maker.on('pause'));
  assert.strictEqual(require('../core/online').mode(), 'name');
});

test('edited messages: the dashboard switch is the antiedit setting, off at first', async () => {
  assert.strictEqual(FIELDS.editSave.type, 'toggle'); assert.strictEqual(values().editSave, false);
  assert.strictEqual((await ok({ editSave: true })).editSave, true); assert.strictEqual(store.watchCfg('edit').mode, 'all');
  store.updateWatch('edit', (w) => { w.mode = 'dm'; }); await ok({ editSave: true });
  assert.strictEqual(store.watchCfg('edit').mode, 'dm', 'a choice made with the command is kept');
  await ok({ editSave: false }); assert.strictEqual(store.watchCfg('edit').mode, 'off');
});

test('auto tag: the dashboard switch is "autotag on" for all groups, and leaves single groups alone when unchanged', async () => {
  const autotag = require('../whatsapp/autotag');
  autotag.setAll(false); autotag.set('111@g.us', true);
  assert.strictEqual(values().autotag, false);
  await ok({ autotag: false }); assert.deepStrictEqual(autotag.state().groups, ['111@g.us'], 'saving it unchanged keeps the single group');
  assert.strictEqual((await ok({ autotag: true })).autotag, true); assert.ok(autotag.isOn('222@g.us'));
  await ok({ autotag: false }); assert.ok(!autotag.isOn('222@g.us')); assert.strictEqual(autotag.state().all, false);
});
