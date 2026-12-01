'use strict';

// .clear: deletes the messages of the chat the command was sent in — the bot's own everywhere, and
// the members' too when the bot is a group admin. Nothing is claimed that did not happen.

require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const msgindex = require('../whatsapp/msgindex');
const cmd = require('../commands/clear');

const DM = '73496235372637@lid';
const GROUP = '120363000000000000@g.us';
const OTHER = '233540000001@s.whatsapp.net';

function fakeSock(t = {}) {
  const calls = { deletes: [], sent: [], modify: [], history: [] };
  const sock = {
    ev: { on() {}, off() {} },
    fetchMessageHistory: async (count, key, anchor) => {
      calls.history.push({ count, key, anchor });
      if (t.history) t.history(calls, sock);
      return 'REQ';
    },
    chatModify: async (mod, jid) => {
      if (t.modifyThrows) throw t.modifyThrows;
      calls.modify.push({ mod, jid });
    },
    sendMessage: async (jid, content) => {
      if (content.delete) {
        if (t.failIds && t.failIds.includes(content.delete.id)) throw new Error('cannot revoke');
        calls.deletes.push({ jid, key: content.delete });
      } else {
        calls.sent.push({ jid, content });
      }
      return { key: { id: `OUT${calls.deletes.length}`, remoteJid: jid, fromMe: true } };
    },
  };
  return { sock, calls };
}

// one chat, five messages: three of ours, two of theirs
function seed(chat, extra = {}) {
  msgindex.forget(chat);
  msgindex.remember(chat, { id: 'M1', remoteJid: chat, fromMe: true });
  msgindex.remember(chat, { id: 'M2', remoteJid: chat, fromMe: false, participant: OTHER });
  msgindex.remember(chat, { id: 'M3', remoteJid: chat, fromMe: true });
  msgindex.remember(chat, { id: 'M4', remoteJid: chat, fromMe: false, participant: OTHER });
  msgindex.remember(chat, { id: 'M5', remoteJid: chat, fromMe: true, ...extra });
  msgindex.remember(chat, { id: 'CMD', remoteJid: chat, fromMe: false, participant: OTHER });
}

const run = (sock, reply, over = {}) => cmd.run({
  sock,
  jid: over.jid || DM,
  msg: { key: { id: 'CMD', remoteJid: over.jid || DM, fromMe: false }, messageTimestamp: 1700000000 },
  prefix: '.',
  reply: reply || (async () => {}),
  historyWait: 200, // the fake phone answers at once; a real one gets the full 12s
  ...over,
});

test('clear: it is a tools command with its aliases', () => {
  assert.strictEqual(cmd.name, 'clear');
  assert.strictEqual(cmd.category, 'tools');
  assert.ok(cmd.aliases.includes('clearchat'));
  assert.ok(cmd.aliases.includes('cleardm'));
});

test('clear: in a direct message it deletes my messages, newest first, and leaves theirs alone', async () => {
  const { sock, calls } = fakeSock();
  seed(DM);
  const said = [];
  await run(sock, async (t) => said.push(t), { isGroup: false });

  assert.strictEqual(calls.deletes.length, 3, 'my three messages, not their two');
  assert.deepStrictEqual(calls.deletes.map((d) => d.key.id), ['M5', 'M3', 'M1'], 'newest first');
  assert.ok(calls.deletes.every((d) => d.key.fromMe === true), 'only my own in a direct chat');
  assert.ok(calls.deletes.every((d) => d.key.remoteJid === DM), 'the chat the command was typed in');
  assert.strictEqual(calls.modify.length, 1, 'the account-side clear also ran');
  assert.strictEqual(calls.modify[0].mod.clear, true);
  assert.match(said[0], /Deleted 3 messages/);
  assert.match(said[0], /Your own messages stay on your phone/);
});

test('clear: in a group where I am an admin the members\' messages go too', async () => {
  const { sock, calls } = fakeSock();
  seed(GROUP);
  const said = [];
  await run(sock, async (t) => said.push(t), { jid: GROUP, isGroup: true, isBotAdmin: true });

  assert.strictEqual(calls.deletes.length, 5, 'three of mine and two of theirs');
  const ids = calls.deletes.map((d) => d.key.id);
  assert.deepStrictEqual(ids.slice(0, 3), ['M5', 'M3', 'M1'], 'my own first: those are the answers people read');
  assert.deepStrictEqual(ids.slice(3).sort(), ['M2', 'M4']);
  const other = calls.deletes.find((d) => d.key.id === 'M2');
  assert.strictEqual(other.key.fromMe, false);
  assert.strictEqual(other.key.participant, OTHER, 'a member message needs the participant');
  assert.match(said[0], /Deleted 5 messages/);
  assert.doesNotMatch(said[0], /make me a group admin/);
});

test('clear: in a group where I am not an admin only my own messages go, and it says so', async () => {
  const { sock, calls } = fakeSock();
  seed(GROUP);
  const said = [];
  await run(sock, async (t) => said.push(t), { jid: GROUP, isGroup: true, isBotAdmin: false });

  assert.strictEqual(calls.deletes.length, 3);
  assert.ok(calls.deletes.every((d) => d.key.fromMe), 'no member message is touched');
  assert.match(said[0], /make me a group admin/);
});

test('clear: a chat with no list asks the phone for its history and then deletes', async () => {
  msgindex.forget(DM);
  const calls = { deletes: [], sent: [], modify: [], history: [] };
  const handlers = [];
  const sock = {
    ev: { on: (n, fn) => handlers.push({ n, fn }), off: () => {} },
    chatModify: async (mod, jid) => calls.modify.push({ mod, jid }),
    fetchMessageHistory: async (count, key, anchor) => {
      calls.history.push({ count, key, anchor });
      // the phone answers through its own event, a moment later
      setTimeout(() => {
        for (const h of handlers) {
          if (h.n === 'messaging-history.set') {
            h.fn({ messages: [
              { key: { id: 'H1', remoteJid: DM, fromMe: true } },
              { key: { id: 'H2', remoteJid: DM, fromMe: true } },
              { key: { id: 'H3', remoteJid: '999@s.whatsapp.net', fromMe: true } },
            ] });
          }
        }
      }, 10);
      return 'REQ';
    },
    sendMessage: async (jid, content) => {
      if (content.delete) calls.deletes.push({ jid, key: content.delete });
      else calls.sent.push({ jid, content });
      return { key: { id: 'OUT', remoteJid: jid, fromMe: true } };
    },
  };

  const said = [];
  await run(sock, async (t) => said.push(t), { isGroup: false });

  assert.strictEqual(calls.history.length, 1, 'one history request');
  assert.strictEqual(calls.history[0].key.id, 'CMD', 'anchored at the command message');
  assert.strictEqual(calls.history[0].anchor, 1700000000000, 'in milliseconds');
  assert.deepStrictEqual(calls.deletes.map((d) => d.key.id), ['H2', 'H1'], 'only that chat, newest first');
  assert.match(said[0], /Deleted 2 messages/);
});

test('clear: when there is nothing of mine it says that, and still clears my side', async () => {
  const { sock, calls } = fakeSock();
  msgindex.forget(DM);
  msgindex.remember(DM, { id: 'THEIRS', remoteJid: DM, fromMe: false });
  const said = [];
  await run(sock, async (t) => said.push(t), { isGroup: false });

  assert.strictEqual(calls.deletes.length, 0, 'nothing of mine to delete');
  assert.strictEqual(calls.modify.length, 1, 'the account-side clear still ran');
  assert.match(said[0], /Cleared my side of this chat/);
});

test('clear: a chat the phone knows nothing about says so instead of pretending', async () => {
  const { sock, calls } = fakeSock();
  msgindex.forget(DM);
  const said = [];
  await run(sock, async (t) => said.push(t), { isGroup: false });

  assert.strictEqual(calls.history.length, 1, 'it asked the phone first');
  assert.strictEqual(calls.deletes.length, 0);
  assert.match(said[0], /no messages of mine on record/);
  assert.doesNotMatch(said[0], /Deleted/);
});

test('clear: only the messages it dealt with leave the list, the untried ones stay', async () => {
  const { sock, calls } = fakeSock();
  msgindex.forget(DM);
  for (let i = 0; i < 120; i += 1) msgindex.remember(DM, { id: `B${i}`, remoteJid: DM, fromMe: true });
  await run(sock, async () => {}, { isGroup: false });

  assert.strictEqual(calls.deletes.length, 80);
  assert.strictEqual(msgindex.list(DM).length, 40, 'the 40 it never got to are still there');
  assert.strictEqual(msgindex.list(DM)[0].id, 'B39', 'the oldest of the leftovers is next');
});

test('msgindex: drop takes exactly the ids it is given', () => {
  msgindex.forget(DM);
  for (const id of ['A', 'B', 'C']) msgindex.remember(DM, { id, remoteJid: DM, fromMe: true });
  assert.strictEqual(msgindex.drop(DM, ['B', 'ZZ']), 1, 'one match');
  assert.deepStrictEqual(msgindex.list(DM).map((e) => e.id), ['C', 'A']);
  assert.strictEqual(msgindex.drop(DM, ['A', 'C']), 2);
  assert.strictEqual(msgindex.list(DM).length, 0, 'the empty bucket is removed');
});

test('clear: a message WhatsApp refuses does not stop the rest', async () => {
  const { sock, calls } = fakeSock({ failIds: ['M3'] });
  seed(DM);
  const said = [];
  await run(sock, async (t) => said.push(t), { isGroup: false });

  assert.deepStrictEqual(calls.deletes.map((d) => d.key.id), ['M5', 'M1'], 'the other two still went');
  assert.match(said[0], /Deleted 2 messages/);
  assert.match(said[0], /1 would not go/);
});

test('clear: it never sends more deletes than one run allows and says how many are left', async () => {
  const { sock, calls } = fakeSock();
  msgindex.forget(DM);
  for (let i = 0; i < 120; i += 1) msgindex.remember(DM, { id: `B${i}`, remoteJid: DM, fromMe: true });
  const said = [];
  await run(sock, async (t) => said.push(t), { isGroup: false });

  assert.strictEqual(calls.deletes.length, 80, 'the cap held');
  assert.match(said[0], /40 more to go/);
});

test('clear: a message without a key id is refused instead of doing damage', async () => {
  const { sock, calls } = fakeSock();
  const said = [];
  await run(sock, async (t) => said.push(t), { msg: { key: {} } });

  assert.strictEqual(calls.deletes.length, 0);
  assert.strictEqual(calls.modify.length, 0);
  assert.match(said[0], /Could not read this message/);
});

test('msgindex: the same message seen twice is one entry, oldest dropped past the limit', () => {
  msgindex.forget(DM);
  for (let i = 0; i < 5; i += 1) msgindex.remember(DM, { id: 'SAME', remoteJid: DM, fromMe: true });
  assert.strictEqual(msgindex.list(DM).length, 1, 'deduplicated by id');

  for (let i = 0; i < msgindex.MAX_PER_CHAT + 25; i += 1) {
    msgindex.remember(DM, { id: `K${i}`, remoteJid: DM, fromMe: true });
  }
  const kept = msgindex.list(DM);
  assert.strictEqual(kept.length, msgindex.MAX_PER_CHAT, 'trimmed to the newest');
  assert.strictEqual(kept[0].id, `K${msgindex.MAX_PER_CHAT + 24}`, 'the newest is first');
});
