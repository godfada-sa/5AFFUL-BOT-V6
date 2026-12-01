'use strict';

// .clear: deletes the chat the command was sent in — direct message or group — and the reply
// after it is the only thing that stays.

require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const cmd = require('../commands/clear');

const DM = '233546023230@s.whatsapp.net';
const GROUP = '120363000000000000@g.us';

// a fake socket that records what the command asks WhatsApp to do
function fakeSock(t) {
  const calls = { modify: [], sent: [] };
  const sock = {
    chatModify: async (mod, jid) => {
      if (t.deleteThrows && 'delete' in mod) throw t.deleteThrows;
      if (t.clearThrows && 'clear' in mod) throw t.clearThrows;
      calls.modify.push({ mod, jid });
    },
    sendMessage: async (jid, content) => {
      calls.sent.push({ jid, content });
      return { key: { id: 'CONFIRM' } };
    },
  };
  return { sock, calls };
}

const run = (sock, reply, over = {}) => cmd.run({
  sock,
  msg: { key: { id: 'CMD1', remoteJid: DM, fromMe: false }, messageTimestamp: 1700000000 },
  jid: DM,
  prefix: '.',
  reply: reply || (async () => { throw new Error('no reply expected on success'); }),
  ...over,
});

test('clear: it is a tools command with its aliases', () => {
  assert.strictEqual(cmd.name, 'clear');
  assert.strictEqual(cmd.category, 'tools');
  assert.ok(cmd.aliases.includes('clearchat'));
  assert.ok(cmd.aliases.includes('cleardm'));
});

test('clear: in a direct message it deletes the chat up to the command, then confirms', async () => {
  const t = {};
  const { sock, calls } = fakeSock(t);
  await run(sock, undefined, {});

  assert.strictEqual(calls.modify.length, 1, 'one chat request');
  const { mod, jid } = calls.modify[0];
  assert.strictEqual(jid, DM, 'the chat the command was typed in');
  assert.strictEqual(mod.delete, true, 'delete chat, not just clear');
  assert.strictEqual(mod.lastMessages.length, 1);
  assert.strictEqual(mod.lastMessages[0].key.id, 'CMD1', 'the range ends at the command');
  assert.strictEqual(mod.lastMessages[0].key.remoteJid, DM);
  assert.strictEqual(mod.lastMessages[0].messageTimestamp, 1700000000);

  assert.strictEqual(calls.sent.length, 1, 'one confirmation');
  assert.strictEqual(calls.sent[0].jid, DM);
  assert.match(calls.sent[0].content.text, /Chat deleted/);
});

test('clear: in a group it works the same way, on the group chat', async () => {
  const t = {};
  const { sock, calls } = fakeSock(t);
  await run(sock, undefined, {
    msg: { key: { id: 'CMD2', remoteJid: GROUP, fromMe: true, participant: DM }, messageTimestamp: 1700000500 },
    jid: GROUP,
    isGroup: true,
  });

  assert.strictEqual(calls.modify.length, 1);
  assert.strictEqual(calls.modify[0].jid, GROUP);
  assert.strictEqual(calls.modify[0].mod.delete, true);
  assert.strictEqual(calls.modify[0].mod.lastMessages[0].key.id, 'CMD2');
  assert.strictEqual(calls.sent[0].jid, GROUP);
  assert.match(calls.sent[0].content.text, /Chat deleted/);
});

test('clear: a library-style timestamp (toNumber) is read as seconds', async () => {
  const t = {};
  const { sock, calls } = fakeSock(t);
  await run(sock, undefined, {
    msg: { key: { id: 'CMD3', remoteJid: DM }, messageTimestamp: { toNumber: () => 1699999999 } },
  });
  assert.strictEqual(calls.modify[0].mod.lastMessages[0].messageTimestamp, 1699999999);
});

test('clear: when deleteChat is refused it falls back to clearChat', async () => {
  const t = { deleteThrows: new Error('deleteChat not allowed') };
  const { sock, calls } = fakeSock(t);
  await run(sock);

  assert.strictEqual(calls.modify.length, 1, 'the fallback request went out');
  assert.strictEqual(calls.modify[0].mod.clear, true);
  assert.match(calls.sent[0].content.text, /Chat cleared/);
});

test('clear: when both hints fail it says so and sends nothing', async () => {
  const t = { deleteThrows: new Error('nope one'), clearThrows: new Error('nope two') };
  const { sock, calls } = fakeSock(t);
  const said = [];
  await run(sock, async (text) => said.push(text));

  assert.strictEqual(calls.sent.length, 0, 'no confirmation on failure');
  assert.strictEqual(said.length, 1);
  assert.match(said[0], /Could not clear this chat: nope two/);
});

test('clear: a message without a key id is refused instead of doing damage', async () => {
  const t = {};
  const { sock, calls } = fakeSock(t);
  const said = [];
  await run(sock, async (text) => said.push(text), { msg: { key: {} } });

  assert.strictEqual(calls.modify.length, 0);
  assert.strictEqual(calls.sent.length, 0);
  assert.match(said[0], /Could not read this message/);
});
