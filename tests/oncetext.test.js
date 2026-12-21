'use strict';
// View-once texts: the command, the "every text I type" mode, and opening the ones that arrive.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.SAFFUL_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'safful-once-'));
const baileys = require('../core/baileys');
const once = require('../whatsapp/oncetext');
const sentIds = require('../whatsapp/sent');
const store = require('../whatsapp/store');
const watchers = require('../whatsapp/watchers');
const { findViewOnce } = require('../whatsapp/unwrap');

const ME = '233000000001';
const FRIEND = '233000000002@s.whatsapp.net';
const GROUP = '111@g.us';
const log = []; // what left the bot, in order
let broken = false;
const sock = {
  user: { id: `${ME}:3@s.whatsapp.net`, lid: '999:3@lid' },
  relayMessage: async (jid, message, o) => { if (broken) throw new Error('no network'); log.push({ jid, message, id: o.messageId }); },
  sendMessage: async (jid, m) => { log.push({ jid, ...m }); return {}; },
  groupMetadata: async () => ({ id: GROUP, subject: 'One', participants: [] }),
  groupFetchAllParticipating: async () => ({}),
};
let n = 0;
const typed = (text, o = {}) => ({ key: { remoteJid: o.jid || FRIEND, fromMe: o.fromMe !== false, id: `T${++n}`, ...(o.participant ? { participant: o.participant } : {}) }, messageTimestamp: Math.floor((o.at || Date.now()) / 1000), message: o.message || { conversation: text } });

test.before(async () => { await baileys.load(); });
test.beforeEach(() => { log.length = 0; broken = false; });
test.after(() => fs.rmSync(process.env.SAFFUL_DATA, { recursive: true, force: true, maxRetries: 3 }));

test('it is off until the owner turns it on', async () => {
  assert.strictEqual(once.mode(), 'off');
  assert.strictEqual(await once.maybe(sock, typed('hi')), false);
  assert.strictEqual(log.length, 0);
});

test('a typed text is sent again as view-once first, and deleted after that', async () => {
  once.setMode('all');
  const m = typed('meet me at 8');
  assert.strictEqual(await once.maybe(sock, m), true);
  assert.deepStrictEqual([log[0].message.extendedTextMessage.text, log[0].message.extendedTextMessage.viewOnce], ['meet me at 8', true]);
  assert.deepStrictEqual(log[1].delete, m.key);
  assert.ok(sentIds.has(log[0].id), 'the bot knows it as its own message');
  // the library really puts the mark on the wire
  const { proto } = baileys.get();
  assert.strictEqual(findViewOnce(proto.Message.decode(proto.Message.encode(proto.Message.fromObject(log[0].message)).finish())).text, 'meet me at 8');
  // its own view-once text is never sent again
  assert.strictEqual(await once.maybe(sock, { ...typed(''), message: log[0].message }), false);
});

test('a reply keeps what it answered and who it tagged', async () => {
  const contextInfo = { stanzaId: 'Q1', participant: FRIEND, mentionedJid: [FRIEND] };
  await once.maybe(sock, typed('', { jid: GROUP, message: { extendedTextMessage: { text: 'yes @2', contextInfo } } }));
  assert.strictEqual(log[0].message.extendedTextMessage.contextInfo.stanzaId, 'Q1');
  assert.deepStrictEqual(log[0].message.extendedTextMessage.contextInfo.mentionedJid, [FRIEND]);
});

test('everything else is left alone', async () => {
  const skip = [
    typed('hi', { fromMe: false }), typed('hi', { jid: `${ME}@s.whatsapp.net` }), typed('hi', { jid: '999@lid' }), typed('hi', { jid: 'status@broadcast' }), typed('hi', { jid: '5@newsletter' }),
    typed('hi', { at: Date.now() - 10 * 60 * 1000 }), typed('', { message: { imageMessage: { caption: 'x' } } }), typed('   '), { ...typed('hi'), synthetic: true },
    typed('', { message: { extendedTextMessage: { text: 'nice', contextInfo: { remoteJid: 'status@broadcast' } } } }),
  ];
  for (const m of skip) assert.strictEqual(await once.maybe(sock, m), false);
  once.setMode('dm');
  assert.strictEqual(await once.maybe(sock, typed('hi', { jid: GROUP })), false);
  once.setMode('group');
  assert.strictEqual(await once.maybe(sock, typed('hi')), false);
  assert.strictEqual(log.length, 0);
  once.setMode('all');
});

test('when it cannot be sent, the typed text is not deleted, and the next one still works', async () => {
  broken = true;
  await assert.rejects(once.maybe(sock, typed('one')));
  assert.strictEqual(log.length, 0);
  broken = false;
  await Promise.all([once.maybe(sock, typed('two')), once.maybe(sock, typed('three'))]);
  assert.deepStrictEqual(log.filter((x) => x.message).map((x) => x.message.extendedTextMessage.text), ['two', 'three']);
});

test('through the real handler: plain words are changed, commands are not', async () => {
  const H = require('../whatsapp/handler');
  if (H.loadCommands) H.loadCommands();
  const wait = () => new Promise((r) => setTimeout(r, 400));
  await H.handleMessage(sock, typed('hello friend'));
  await wait();
  assert.ok(log.some((x) => x.message && x.message.extendedTextMessage.text === 'hello friend'));
  log.length = 0;
  await H.handleMessage(sock, typed(`${store.effectivePrefix()}ping`));
  await wait();
  assert.ok(!log.some((x) => x.message || x.delete));
});

test('the command: here, to a number, and the auto switch', async () => {
  const cmd = require('../commands/viewoncetext');
  const said = [];
  const run = (rest) => cmd.run({ sock, jid: GROUP, msg: typed('x', { jid: GROUP }), rest, prefix: '.', reply: async (t) => said.push(t) });
  await run('see you');
  assert.deepStrictEqual([log[0].jid, log[0].message.extendedTextMessage.text], [GROUP, 'see you']);
  assert.ok(log[1].delete);
  log.length = 0;
  await run('+233 000 000 002 | secret');
  assert.deepStrictEqual([log[0].jid, log[0].message.extendedTextMessage.text], [FRIEND, 'secret']);
  for (const [word, mode] of [['off', 'off'], ['on', 'all'], ['groups', 'group'], ['dm', 'dm']]) { await run(`auto ${word}`); assert.strictEqual(once.mode(), mode); }
  log.length = 0;
  broken = true;
  await run('lost');
  assert.strictEqual(log.length, 0);
  assert.match(said.at(-1), /could not send/);
  once.setMode('off');
});

test('a view-once text that arrives is saved for the owner, and vv opens it', async () => {
  const message = { extendedTextMessage: { text: 'my secret', viewOnce: true } };
  store.updateWatch('viewonce', (w) => { w.mode = 'all'; });
  watchers.early(sock, typed('', { fromMe: false, message }));
  for (let i = 0; i < 50 && !log.length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.match(log[0].text, /View-once text[\s\S]*my secret$/);
  store.updateWatch('viewonce', (w) => { w.mode = 'off'; });
  log.length = 0;
  const msg = { key: { remoteJid: GROUP, fromMe: true, id: 'V1' }, message: { extendedTextMessage: { text: '.vv', contextInfo: { stanzaId: 'Z', participant: FRIEND, quotedMessage: message } } } };
  await require('../commands/vv').run({ sock, jid: GROUP, msg, args: [], reply: async () => {}, prefix: '.', botIds: [ME], silent: true });
  assert.match(log[0].text, /my secret$/);
  assert.ok(!log[0].jid.endsWith('@g.us'), 'never shown in the group');
  assert.strictEqual(findViewOnce({ conversation: 'plain' }, true), null);
});
