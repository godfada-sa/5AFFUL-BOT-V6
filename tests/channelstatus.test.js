'use strict';
// Statuses of channels and groups are viewed like the ones of contacts. The packets go through the real WhatsApp library, so the test
// breaks when the library starts to hand them over in another way.
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const EventEmitter = require('node:events');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const baileys = require('../core/baileys');
const store = require('../whatsapp/store');
const autoview = require('../whatsapp/autoview');
console.log = () => {};
console.error = () => {};

baileys.setForTests({ generateMessageIDV2: () => 'ID' + Math.random().toString(36).slice(2, 10).toUpperCase() });
autoview.timing.channelAnswerMs = 60;

const CHANNEL = '120363000000000001@newsletter';
const GROUP = '120363000000000002@g.us';
const ANA = '27833333333@s.whatsapp.net';
const now = () => String(Math.floor(Date.now() / 1000));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// what the library makes of a packet from WhatsApp
async function received(node) {
  const lib = path.dirname(require.resolve('@whiskeysockets/baileys'));
  const { decryptMessageNode } = await import(pathToFileURL(path.join(lib, 'Utils', 'decode-wa-message.js')).href);
  const quiet = { trace() {}, debug() {}, info() {}, warn() {}, error() {}, child() { return this; } };
  const opened = async (x) => Buffer.concat([Buffer.from(x.msg || x.ciphertext), Buffer.from([1])]);
  const keys = { supportsStatusSessions: true, lidMapping: { getLIDForPN: async () => null, getPNForLID: async () => null, storeLIDPNMappings: async () => {} }, migrateSession: async () => ({}), decryptMessage: opened, decryptGroupMessage: opened };
  const { fullMessage, decrypt } = decryptMessageNode(node, '27899999999:1@s.whatsapp.net', '111:1@lid', keys, quiet);
  await decrypt();
  return fullMessage;
}
const bytes = async (m) => { const { proto } = await import('protococktail'); return proto.Message.encode(proto.Message.fromObject(m)).finish(); };
const channelStatus = async (id, server_id, m = { extendedTextMessage: { text: 'hello' } }, tag = 'status') =>
  received({ tag, attrs: { from: CHANNEL, id, server_id, t: now(), type: 'text' }, content: [{ tag: 'plaintext', attrs: {}, content: await bytes(m) }] });
const groupStatus = async (id, m, tag = 'status') =>
  received({ tag, attrs: { from: GROUP, participant: ANA, id, t: now(), type: 'media' }, content: [{ tag: 'enc', attrs: { type: 'skmsg', v: '2' }, content: await bytes(m) }] });

// a connection that answers the views of channel statuses: 'ok', 'no-mark' (refuses the status mark), 'refuse' or 'silent'
function connect(answers = 'ok') {
  const ws = Object.assign(new EventEmitter(), { isOpen: true });
  const out = { views: [], receipts: [] };
  const sock = {
    ev: new EventEmitter(), ws, user: { id: '27899999999:1@s.whatsapp.net', lid: '999:1@lid' },
    readMessages: async () => {},
    sendReceipt: async (jid, who, ids, type, mark) => out.receipts.push([jid, who, ids[0], type, mark]),
    sendNode: async (n) => {
      if (n.attrs.type !== 'view') return;
      out.views.push(n);
      const bad = answers === 'refuse' || (answers === 'no-mark' && n.attrs.class);
      if (answers !== 'silent') setTimeout(() => ws.emit(`CB:ack,id:${n.attrs.id}`, { attrs: bad ? { error: '400' } : {} }), 3);
    },
  };
  autoview._pending.clear();
  autoview.attach(sock);
  out.get = (...messages) => sock.ev.emit('messages.upsert', { messages, type: 'notify' });
  return out;
}
test.beforeEach(() => store.updateStatusCfg((s) => { s.view = true; s.viewDelayMin = 0; }));

test('a channel status is viewed with its number in the channel, once', async () => {
  const c = connect();
  const m = await channelStatus('CH1', '123');
  assert.strictEqual(m.statusKind, 'channel');
  c.get(m, await channelStatus('CH1', '123'));
  await pause(40);
  assert.strictEqual(c.views.length, 1);
  const { id, ...attrs } = c.views[0].attrs;
  assert.ok(id);
  assert.deepStrictEqual(attrs, { to: CHANNEL, type: 'view', class: 'status' });
  assert.deepStrictEqual(c.views[0].content[0].content, [{ tag: 'item', attrs: { server_id: '123' } }]);
  assert.deepStrictEqual(c.receipts, [[CHANNEL, undefined, 'CH1', 'read-self', 'status']], 'the phone sees it as opened too');
  c.get(m);
  await pause(20);
  assert.strictEqual(c.views.length, 1);
});

test('ordinary channel posts, likes and empty packets are left alone', async () => {
  const c = connect();
  c.get(
    await channelStatus('CH2', '124', { conversation: 'a post' }, 'message'),
    await channelStatus('CH3', '125', { reactionMessage: { text: '❤' } }),
    { ...(await channelStatus('CH4', '126')), message: undefined },
  );
  await pause(30);
  assert.strictEqual(c.views.length, 0);
});

test('WhatsApp refuses the status mark: sent once more without it; refused again: given up', async () => {
  let c = connect('no-mark');
  c.get(await channelStatus('CH5', '127'));
  await pause(50);
  assert.deepStrictEqual(c.views.map((v) => v.attrs.class), ['status', undefined]);
  assert.strictEqual(c.receipts.length, 1);
  c = connect('refuse');
  const m = await channelStatus('CH6', '128');
  c.get(m);
  await pause(50);
  c.get(m);
  await pause(30);
  assert.strictEqual(c.views.length, 2, 'never asked a third time');
  assert.strictEqual(autoview._pending.size, 0);
});

test('a slow answer to a channel view never holds up the status of a contact', async () => {
  const c = connect('silent');
  c.get(await channelStatus('CH7', '129'), await channelStatus('CH8', '130'));
  c.get({ key: { remoteJid: 'status@broadcast', participant: ANA, id: 'P1', fromMe: false } });
  await pause(25);
  assert.ok(c.receipts.some((r) => r[2] === 'P1' && r[3] === 'read'));
  assert.strictEqual(c.views.length, 1, 'channel statuses go one after the other');
  await pause(160);
  assert.strictEqual(c.views.length, 2);
});

test('a group status is viewed in the group; chat, likes and a deleted status are not', async () => {
  const c = connect();
  const post = { groupStatusMessageV2: { message: { imageMessage: { mimetype: 'image/jpeg' } } } };
  c.get(await groupStatus('G1', post), await groupStatus('G2', post, 'message'));
  c.get(
    await groupStatus('G3', { conversation: 'hi' }, 'message'),
    await groupStatus('G4', { reactionMessage: { text: '❤' } }),
    await groupStatus('G5', { groupStatusMessageV2: { message: { protocolMessage: { type: 0, key: { id: 'G1' } } } } }),
  );
  await pause(30);
  assert.deepStrictEqual(c.receipts, [[GROUP, ANA, 'G1', 'read', 'status'], [GROUP, ANA, 'G2', 'read', 'status']]);
});

test('off views nothing, and the delay counts for channels too', async () => {
  store.updateStatusCfg((s) => { s.view = false; });
  let c = connect();
  c.get(await channelStatus('CH9', '131'));
  assert.strictEqual(autoview._pending.size, 0);
  store.updateStatusCfg((s) => { s.view = true; s.viewDelayMin = 5; });
  c = connect();
  c.get(await channelStatus('CH10', '132'));
  await pause(20);
  assert.strictEqual(c.views.length, 0);
  assert.ok(autoview._pending.has('CH10'));
  autoview._pending.clear();
});
