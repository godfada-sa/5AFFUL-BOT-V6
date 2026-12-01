// One owner chat, one destination: the phone and the second device address the same chat
// two ways (phone number / LID), so a view-once copy must never open a second chat on a device.
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const baileys = require('../core/baileys');
const store = require('../whatsapp/store');
const handler = require('../whatsapp/handler');
const watchers = require('../whatsapp/watchers');
const owner = require('../whatsapp/owner');
const idmap = require('../whatsapp/idmap');
const vv = require('../commands/vv');

baileys.setForTests({ downloadMediaMessage: async (m) => Buffer.from(`FILE-${m.key.id}`) });

const OWNER_PN = '27800000001@s.whatsapp.net'; // tests/_setup.js sets the owner number
const OWNER_LID = '162629658124452@lid';
const FRIEND = '27833333333@s.whatsapp.net';
const FULL = { mediaKey: 'k', url: 'https://x', directPath: '/d', mimetype: 'image/jpeg', caption: 'look' };

let sent;
const mkSock = (extra = {}) => {
  const sock = {
    user: { id: '27899999999:1@s.whatsapp.net' },
    sendMessage: async (j, c) => { sent.push({ j, c }); return { key: { id: `K${sent.length}` } }; },
    groupMetadata: async () => ({ subject: 'G', participants: [] }),
    requestPlaceholderResend: async () => {},
    ...extra,
  };
  return sock;
};
const fresh = () => { sent = []; return mkSock(); };
const settle = async () => { await handler.idle(); await new Promise((r) => setTimeout(r, 120)); };
const copies = () => sent.filter((s) => s.c.image);
const now = () => Math.floor(Date.now() / 1000);
const fromOwner = (jid, id, alt) => ({
  key: { remoteJid: jid, id, fromMe: false, ...(alt ? { remoteJidAlt: alt } : {}) },
  message: { conversation: 'hello' },
  messageTimestamp: now(),
  pushName: 'Safful Jnr',
});
const quotedOnce = (target) => ({
  contextInfo: { stanzaId: target, participant: FRIEND, quotedMessage: { viewOnceMessageV2: { message: { imageMessage: FULL } } } },
});

test('owner chat: the learned LID wins and the phone number never moves the copy back', () => {
  const sock = mkSock();
  idmap.learn(OWNER_LID, OWNER_PN);
  owner.remember(OWNER_LID);
  assert.strictEqual(owner.ownerChat(sock), OWNER_LID);
  owner.remember(OWNER_PN); // the phone writes to the bot again
  assert.strictEqual(owner.ownerChat(sock), OWNER_LID, 'the phone-number form resolves to the same chat, not a second one');
  owner.remember(OWNER_LID);
  assert.strictEqual(owner.ownerChat(sock), OWNER_LID);
});

test('owner chat: the phone number and the LID of one person are one chat', () => {
  assert.strictEqual(owner.sameChat(OWNER_PN, OWNER_LID), true);
  assert.strictEqual(owner.sameChat(OWNER_LID, OWNER_PN), true);
  assert.strictEqual(owner.sameChat(OWNER_LID, OWNER_LID), true);
  assert.strictEqual(owner.sameChat('27833333333@s.whatsapp.net', OWNER_PN), false);
  assert.strictEqual(owner.sameChat('162629658124452@s.whatsapp.net', OWNER_PN), false);
  assert.strictEqual(owner.sameChat(null, OWNER_PN), false);
});

test('a destination saved in the phone-number form resolves to the same single chat', () => {
  const sock = mkSock();
  idmap.learn(OWNER_LID, OWNER_PN);
  owner.remember(OWNER_LID);

  store.updateWatch('viewonce', (w) => { w.to = OWNER_PN; });
  assert.strictEqual(watchers.dest(sock, store.watchCfg('viewonce'), FRIEND), OWNER_LID);

  store.updateWatch('viewonce', (w) => { w.to = OWNER_LID; });
  assert.strictEqual(watchers.dest(sock, store.watchCfg('viewonce'), FRIEND), OWNER_LID);

  store.updateWatch('viewonce', (w) => { w.to = null; });
  assert.strictEqual(watchers.dest(sock, store.watchCfg('viewonce'), FRIEND), OWNER_LID);
});

test('a reply copy after both devices wrote goes to one chat only', async () => {
  store.setCmdReact('off');
  store.updateWatch('viewonce', (w) => { w.mode = 'off'; w.reply = true; w.to = null; });
  const sock = fresh();

  // the owner writes from the second device (LID form of the chat) ...
  await handler.handleMessage(sock, fromOwner(OWNER_LID, 'O1', OWNER_PN));
  await settle();
  // ... and then from the phone, which hands us the phone number of the SAME chat
  await handler.handleMessage(sock, fromOwner(OWNER_PN, 'O2', OWNER_LID));
  await settle();
  assert.strictEqual(copies().length, 0, 'nothing was copied yet');

  await handler.handleMessage(sock, {
    key: { remoteJid: FRIEND, id: 'R1', fromMe: false },
    message: { extendedTextMessage: { text: 'nice', ...quotedOnce('V1') } },
    messageTimestamp: now(),
    pushName: 'Ada',
  });
  await settle();
  assert.strictEqual(copies().length, 1, 'exactly one copy');
  assert.strictEqual(copies()[0].j, OWNER_LID, 'in the single owner chat, never in a second one');
});

test('the automatic copy after both devices wrote goes to one chat only', async () => {
  store.updateWatch('viewonce', (w) => { w.mode = 'dm'; w.to = null; });
  const sock = fresh();
  await handler.handleMessage(sock, fromOwner(OWNER_LID, 'O3', OWNER_PN));
  await settle();
  await handler.handleMessage(sock, fromOwner(OWNER_PN, 'O4', OWNER_LID));
  await settle();

  await handler.handleMessage(sock, {
    key: { remoteJid: FRIEND, id: 'V2', fromMe: false },
    message: { viewOnceMessageV2: { message: { imageMessage: FULL } } },
    messageTimestamp: now(),
    pushName: 'Ada',
  });
  await settle();
  assert.strictEqual(copies().length, 1, 'one copy for one view-once');
  assert.strictEqual(copies()[0].j, OWNER_LID, 'and it lands in the single owner chat');
  store.updateWatch('viewonce', (w) => { w.mode = 'off'; w.reply = false; });
});

test('vv typed on the second device sends the file once, to the one owner chat', async () => {
  store.updateWatch('viewonce', (w) => { w.mode = 'off'; w.reply = false; w.to = null; });
  const sock = fresh();
  const out = [];
  await handler.handleMessage(sock, fromOwner(OWNER_LID, 'O5', OWNER_PN));
  await settle();
  await handler.handleMessage(sock, fromOwner(OWNER_PN, 'O6', OWNER_LID)); // the phone wrote last
  await settle();
  sent.length = 0;
  await vv.run({
    sock,
    jid: OWNER_LID, // the second device addresses the same chat by LID
    msg: { key: { remoteJid: OWNER_LID, id: 'V3', fromMe: true }, message: { extendedTextMessage: { text: '.vv', ...quotedOnce('V3') } } },
    args: [],
    reply: async (t) => out.push(t),
    prefix: '.',
    botIds: ['27899999999'],
    silent: false,
  });
  const files = copies();
  assert.strictEqual(out.length, 0, 'no error was reported');
  assert.strictEqual(files.length, 1, 'one file, never a second copy');
  assert.strictEqual(files[0].j, OWNER_LID, 'in the single owner chat');
  assert.strictEqual(files[0].c.image.toString(), 'FILE-V3');
});
