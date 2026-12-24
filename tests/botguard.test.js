'use strict';
// Anti-bot for all chats: off, dms, groups, all. People must never be taken for bots by the look of a message id alone.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.SAFFUL_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'safful-bg-'));
process.env.OWNER_NUMBER = '233000000001';
const store = require('../whatsapp/store');
const guard = require('../whatsapp/botguard');
const protect = require('../whatsapp/protect');
const unblock = require('../commands/unblock');
const antibot = require('../commands/groupextras').find((c) => c.name === 'antibot');

const BOT = '233111111111@s.whatsapp.net';
const told = [];
const queries = [];
const sock = {
  user: { id: '233000000001:3@s.whatsapp.net' },
  sendMessage: async (jid, m) => { told.push(m.text || m); return {}; },
  query: async (q) => { queries.push(q.content[0].attrs); },
  updateBlockStatus: async () => {},
};
let n = 0;
const hex = (len) => (++n).toString(16).toUpperCase().padStart(len, '0');
const web = () => `3EB0${hex(18)}`; // a bot, or a person on WhatsApp Web
const old = () => `BAE5${hex(12)}`; // only bots
const phone = () => `A5${hex(30)}`;
const msg = (jid, id, at, extra = {}) => ({ key: { remoteJid: jid, id, fromMe: false, ...extra.key }, message: extra.message || { conversation: 'hi' }, messageTimestamp: at });
const mine = (jid, at) => guard.sentByMe(jid, { key: { id: phone(), fromMe: true }, message: { conversation: 'x' }, messageTimestamp: at });
const fresh = (where, how = 'ignore') => { guard._reset(); guard.set({ where, how }); told.length = 0; queries.length = 0; };

test.after(async () => {
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(process.env.SAFFUL_DATA, { recursive: true, force: true, maxRetries: 3 });
});

test('off by default, and only the chosen places', async () => {
  assert.deepStrictEqual(guard.cfg(), { where: 'off', how: 'ignore' });
  assert.strictEqual(await guard.incoming(sock, msg(BOT, old(), 1), BOT), false);
  fresh('groups');
  assert.strictEqual(await guard.incoming(sock, msg(BOT, old(), 1), BOT), false);
  fresh('all');
  assert.ok(guard.on('dms') && guard.on('groups'));
});

test('a sure bot is ignored, the owner hears it once, and a phone message on that number still comes through', async () => {
  fresh('dms');
  assert.strictEqual(await guard.incoming(sock, msg(BOT, old(), 1), BOT), true);
  assert.strictEqual(await guard.incoming(sock, msg(BOT, web(), 2), BOT), true);
  assert.strictEqual(told.length, 1);
  assert.match(told[0], /antibot allow 233111111111/);
  assert.strictEqual(await guard.incoming(sock, msg(BOT, phone(), 3), BOT), false);
  assert.strictEqual(queries.length, 0, 'nobody is blocked');
});

test('a person on WhatsApp Web is left alone, also after one quick answer', async () => {
  fresh('dms', 'block');
  for (let i = 0; i < 10; i += 1) assert.strictEqual(await guard.incoming(sock, msg(BOT, web(), 100 + i), BOT), false);
  for (let i = 0; i < 6; i += 1) {
    mine(BOT, 1000 + i * 100);
    assert.strictEqual(await guard.incoming(sock, msg(BOT, web(), 1000 + i * 100 + (i % 2 ? 1 : 9)), BOT), false);
  }
  assert.strictEqual(queries.length, 0);
});

test('three instant answers in a row make a bot, and block blocks it; unblock brings it back for good', async () => {
  fresh('dms', 'block');
  const got = [];
  for (let i = 0; i < 3; i += 1) { mine(BOT, 1000 + i * 60); got.push(await guard.incoming(sock, msg(BOT, web(), 1001 + i * 60), BOT)); }
  assert.deepStrictEqual(got, [false, false, true]);
  assert.strictEqual(queries[0].action, 'block');
  assert.match(told[0], /Blocked a bot/);
  await unblock.run({ sock, jid: BOT, msg: { key: {}, message: { conversation: '' } }, args: ['233111111111'], reply: async () => {}, isGroup: false });
  assert.strictEqual(queries.at(-1).action, 'unblock');
  assert.strictEqual(await guard.incoming(sock, msg(BOT, old(), 2000), BOT), false);
});

test('a bot known only by its hidden id can be unblocked with the number from the notice', async () => {
  fresh('dms', 'block');
  const lid = '987654321012345@lid';
  await guard.incoming(sock, msg(lid, old(), 1), lid);
  queries.length = 0;
  await unblock.run({ sock, jid: BOT, msg: { key: {}, message: { conversation: '' } }, args: ['987654321012345'], reply: async () => {}, isGroup: false });
  assert.deepStrictEqual(queries[0], { action: 'unblock', jid: lid });
});

test('status: quick likes on three statuses make a bot; one like, a person and helpers do not', async () => {
  fresh('dms', 'block');
  const like = (who, post, at, id = web()) => guard.status(sock, msg('status@broadcast', id, at, { key: { participant: who }, message: { reactionMessage: { text: '❤', key: { id: post } } } }), (k) => k === '233222222222');
  const posts = ['P1', 'P2', 'P3'];
  for (const [i, id] of posts.entries()) await guard.status(sock, { key: { remoteJid: 'status@broadcast', id, fromMe: true }, message: { conversation: 'x' }, messageTimestamp: 1000 * (i + 1) });
  for (let i = 0; i < 3; i += 1) await like(BOT, 'P1', 1005);
  assert.strictEqual(queries.length, 0, 'the same status counts once');
  for (const [i, id] of posts.entries()) { await like('233222222222@s.whatsapp.net', id, 1000 * (i + 1) + 2, old()); await like('233333333333@s.whatsapp.net', id, 1000 * (i + 1) + 2, phone()); }
  assert.strictEqual(queries.length, 0);
  await like(BOT, 'P2', 2005); await like(BOT, 'P3', 3005);
  assert.strictEqual(queries.length, 1);
});

test('groups: all groups delete, a group that switched it off keeps that, and nobody is removed', async () => {
  fresh('groups');
  const G = '120363000000000001@g.us';
  const done = [];
  const s = { ...sock, sendMessage: async (j, m) => { done.push(m); return {}; }, groupParticipantsUpdate: async () => { done.push('kick'); } };
  const run = () => protect.runProtections({ sock: s, msg: msg(G, old(), 1, { key: { participant: BOT } }), jid: G, text: 'hi', getRoles: async () => ({ isBotAdmin: true, isAdmin: false, isOwner: false }) });
  assert.strictEqual(await run(), true);
  assert.ok(done.some((m) => m.delete) && !done.includes('kick'));
  const ctx = (args, isGroup) => ({ sock, jid: G, args, msg: { key: {} }, reply: async (t) => { ctx.last = t; }, prefix: '.', isBotAdmin: true, isGroup });
  await antibot.run(ctx(['off'], true));
  assert.strictEqual(await run(), false);
  await antibot.run(ctx(['all'], false));
  assert.strictEqual(guard.cfg().where, 'all');
  assert.match(ctx.last, /Works in:\* All/);
  await antibot.run(ctx(['off'], false));
  assert.strictEqual(store.getAuto('antibot').where, 'off');
});

test('through the real message path: a bot gets no answer to a command, a person does', async () => {
  fresh('dms');
  store.setMode('public');
  const { handleMessage } = require('../whatsapp/handler');
  const now = Math.floor(Date.now() / 1000);
  await handleMessage(sock, msg(BOT, old(), now, { message: { conversation: '.ping' } }));
  await new Promise((r) => setTimeout(r, 300));
  assert.strictEqual(told.length, 1, 'only the notice to the owner');
  assert.match(told[0], /Ignoring a bot/);
  await handleMessage(sock, msg('233444444444@s.whatsapp.net', phone(), now, { message: { conversation: '.ping' } }));
  await new Promise((r) => setTimeout(r, 500));
  assert.ok(told.length > 1, 'the person got an answer');
  guard.set({ where: 'off' });
});
