require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const baileys = require('../core/baileys');
const store = require('../whatsapp/store');
const handler = require('../whatsapp/handler');
const context = require('../whatsapp/context');
const maker = require('../core/maker');
const tapmenu = require('../whatsapp/tapmenu');
const { groupByCategory } = require('../whatsapp/categories');

const BOT = '27800000001'; // the bot runs on the owner's own number
const ME = `${BOT}@s.whatsapp.net`;
const AMA = '27810001234@s.whatsapp.net';
const GROUP = '120363000000000001@g.us';
const said = []; // everything the bot sends: { to, text | list | image }
const nodes = [];
let refuse = null; // the error WhatsApp answers a list with
let wsOn = {};
const sock = {
  user: { id: `${BOT}:7@s.whatsapp.net`, lid: '555:7@lid' },
  ws: { on: (e, f) => { wsOn[e] = f; if (e.startsWith('CB:ack,id:')) setTimeout(() => f({ attrs: refuse ? { error: refuse } : {} }), 5); }, off: (e) => { delete wsOn[e]; } },
  sendMessage: async (to, c) => { said.push({ to, text: c.text, image: !!c.image, react: !!c.react }); return { key: { id: `S${said.length}`, remoteJid: to, fromMe: true }, message: {} }; },
  relayMessage: async (to, message, opts) => {
    const { proto } = baileys.get();
    const back = proto.Message.decode(proto.Message.encode(message).finish()); // what really arrives on a phone
    said.push({ to, list: back.listMessage, id: opts.messageId });
    nodes.push(opts.additionalNodes);
    return opts.messageId;
  },
  groupMetadata: async () => ({ id: GROUP, subject: 'G', participants: [{ id: ME, admin: 'admin' }, { id: AMA, admin: null }] }),
};
let n = 0;
const stamp = () => Math.floor(Date.now() / 1000);
const settle = async () => { await handler.idle(); await new Promise((r) => setTimeout(r, 60)); };
const from = (chat, who) => ({ remoteJid: chat, id: `3EB0${++n}`, fromMe: who === ME, ...(chat.endsWith('@g.us') ? { participant: who } : {}) });
const type = async (text, who = ME, chat = ME) => { await handler.handleMessage(sock, { key: from(chat, who), message: { conversation: text }, messageTimestamp: stamp() }); await settle(); };
// somebody picks a row. author: who wrote the list that was tapped
const tap = async (rowId, { who = ME, chat = ME, author = ME, stanzaId = 'LIST' } = {}) => {
  const listResponseMessage = { title: 'x', listType: 1, singleSelectReply: { selectedRowId: rowId }, contextInfo: { stanzaId, ...(author ? { participant: author } : {}) } };
  await handler.handleMessage(sock, { key: from(chat, who), message: { listResponseMessage }, messageTimestamp: stamp() });
  await settle();
};
const lists = () => said.filter((s) => s.list).map((s) => s.list);
const texts = () => said.filter((s) => s.text).map((s) => s.text);
const ids = (list) => list.sections.flatMap((s) => s.rows.map((r) => r.rowId));
const reset = () => { said.length = 0; nodes.length = 0; refuse = null; context.reset(); tapmenu._reset(); };

test.before(async () => {
  await baileys.load();
  store.setCmdReact('off');
});
test.beforeEach(reset);

test('.menu: the picture first, then a list of ten rows with the mark WhatsApp wants', async () => {
  await type('.menu');
  assert.ok(said[0].image || said[0].text, 'the written menu comes first and is not gone');
  const [list] = lists();
  assert.strictEqual(lists().length, 1);
  assert.strictEqual(list.listType, 1);
  assert.strictEqual(list.buttonText, 'Open menu');
  assert.strictEqual(ids(list).length, 10);
  assert.deepStrictEqual([ids(list)[0], ids(list)[9]], ['5a:menu:download', '5a:menu:more']);
  assert.deepStrictEqual(nodes[0], [{ tag: 'biz', attrs: {}, content: [{ tag: 'list', attrs: { type: 'product_list', v: '2' } }] }]);
});

test('from the first list to an answer, only by tapping', async () => {
  await tap('5a:menu:fun');
  assert.deepStrictEqual(texts(), [], 'one message for one tap');
  assert.ok(ids(lists()[0]).every((r) => /^5a:menu:fun:\d+$/.test(r)));
  reset();
  await tap('5a:menu:fun:1');
  assert.ok(ids(lists()[0]).includes('5a:cmd:coin'), ids(lists()[0]).join());
  reset();
  await tap('5a:cmd:coin');
  assert.match(texts()[0], /Heads|Tails/);
  assert.strictEqual(lists().length, 0);
  reset();
  await tap('5a:menu:more');
  assert.ok(ids(lists()[0]).includes('5a:menu:owner'));
  reset();
  await tap('5a:cmd:weather');
  assert.match(texts()[0], /weather Lagos/, 'a command that needs words says how to use it');
});

test('typing a category still gives the whole written list', async () => {
  await type('.menu fun');
  assert.match(texts()[0], /FUN[\s\S]*coin[\s\S]*wyr/);
  assert.strictEqual(lists().length, 1);
  assert.ok(said[0].text, 'the text is first');
});

test('every command can be reached, and every list keeps to the sizes WhatsApp allows', () => {
  for (const owner of [true, false]) {
    const sections = groupByCategory(handler.commandList, owner);
    const seen = new Set();
    const check = (rows) => {
      assert.ok(rows.length > 0 && rows.length <= 10, `${rows.length} rows`);
      assert.strictEqual(new Set(rows.map((r) => r.rowId)).size, rows.length);
      for (const r of rows) {
        assert.ok(r.title && r.title.length <= 24, r.title);
        assert.ok(r.description.length <= 72, r.description);
        seen.add(r.rowId);
      }
    };
    check(tapmenu.main(sections));
    check(tapmenu.main(sections, { more: true }));
    for (const s of sections) {
      assert.ok(seen.has(`5a:menu:${s.key}`), `${s.key} has no row`);
      const first = tapmenu.inCategory(s, '.');
      check(first.rows);
      if (first.rows[0].rowId.startsWith('5a:menu')) first.rows.forEach((r, i) => check(tapmenu.inCategory(s, '.', i + 1).rows));
      for (const c of s.cmds) assert.ok(seen.has(`5a:cmd:${c.name}`), `${c.name} cannot be reached`);
    }
  }
  const few = groupByCategory(handler.commandList, true).slice(0, 4);
  assert.strictEqual(tapmenu.main(few).length, 4);
  assert.deepStrictEqual(tapmenu.main(few, { more: true }), []);
});

test('a list made by somebody else does nothing, even when the owner taps it', async () => {
  for (const id of ['5a:cmd:coin', '5a:menu:fun', '5a:cmd:restart']) {
    await tap(id, { author: AMA });
    await tap(id, { author: AMA, chat: GROUP });
    await tap(id, { author: '', stanzaId: 'UNKNOWN' });
    await tap(id, { author: `${BOT}0@s.whatsapp.net` });
  }
  assert.deepStrictEqual(said, []);
  await tap('5a:cmd:coin', { author: '555@lid' });
  assert.strictEqual(texts().length, 1, 'the bot\'s own hidden id counts as the bot');
});

test('strange rows do nothing', async () => {
  for (const id of ['', 'coin', '.restart', '5a:cmd:', '5a:cmd:coin\n.restart', '5a:cmd:coin extra', '5a:run:coin', '5a:cmd:../x', '5A:CMD:COIN', `5a:cmd:${'a'.repeat(60)}`]) await tap(id);
  assert.deepStrictEqual(said, []);
  await tap('5a:cmd:constructor');
  assert.match(texts()[0], /No command found/);
});

test('a tap never runs a command that changes something: it shows how to use it', async () => {
  const never = handler.commandList.filter((c) => !tapmenu.runs(c));
  for (const name of ['restart', 'kick', 'leaveall', 'backup', 'clear', 'endgame', 'mode', 'antidelete', 'update', 'lockdown', 'broadcast']) assert.ok(never.some((c) => c.name === name), name);
  for (const c of handler.commandList.filter(tapmenu.runs)) assert.ok(!c.ownerOnly && !c.realOwnerOnly && !c.botAdminRequired && c.category !== 'owner' && !c.pluginId, c.name);
  await tap('5a:cmd:restart');
  assert.match(texts()[0], /RESTART[\s\S]*Owner/);
  reset();
  await tap('5a:cmd:clear');
  assert.match(texts()[0], /CLEAR/);
  assert.strictEqual(texts().length, 1);
});

test('the normal rules stay: private mode, and games only for admins', async () => {
  const mode = store.getMode();
  try {
    store.setMode('private');
    await tap('5a:cmd:coin', { who: AMA, chat: GROUP });
    await tap('5a:menu:fun', { who: AMA, chat: AMA });
    assert.deepStrictEqual(said.filter((s) => !s.react), [], 'a stranger gets no answer in private mode');
    store.setMode('public');
    await tap('5a:cmd:coin', { who: AMA, chat: GROUP });
    assert.match(texts()[0], /Heads|Tails/);
    reset();
    await tap('5a:cmd:wordle', { who: AMA, chat: GROUP });
    assert.deepStrictEqual(texts(), ['⚠️ *Only a group admin can start wordle.*']);
    reset();
    await type('.wordle', AMA, GROUP);
    assert.deepStrictEqual(texts(), [], 'typed: no answer, as before');
    await tap('5a:menu:owner', { who: AMA, chat: GROUP });
    assert.ok(!said.some((s) => s.list), 'owner commands are never listed for others');
  } finally {
    store.setMode(mode);
  }
});

test('WhatsApp refuses a list: the person who tapped gets the written one, and no more lists are sent', async () => {
  refuse = '405';
  await tap('5a:menu:fun');
  assert.match(texts()[0], /FUN[\s\S]*coin/);
  assert.strictEqual(tapmenu.on(), false);
  const before = lists().length;
  await type('.menu');
  assert.strictEqual(lists().length, before);
});

test('the owner can switch it off, and the maker can pause it for every bot', async () => {
  store.setAuto('tapMenu', false);
  await type('.menu fun');
  assert.strictEqual(lists().length, 0);
  assert.strictEqual(texts().length, 1);
  store.setAuto('tapMenu', true);
  await maker.follow(sock, { pause: [{ name: 'tapmenu', why: '' }] });
  reset();
  await type('.menu fun');
  assert.strictEqual(lists().length, 0);
  await maker.follow(sock, { pause: [] });
  await type('.menu fun');
  assert.strictEqual(lists().length, 1);
});

test('quick taps never make a person look like a bot', async () => {
  const guard = require('../whatsapp/botguard');
  guard._reset();
  store.setAuto('botGuard', undefined);
  const where = guard.cfg();
  const keep = JSON.parse(JSON.stringify(where));
  guard.set({ ...keep, where: 'all' });
  try {
    for (let i = 0; i < 6; i += 1) {
      guard.sentByMe(AMA, { key: { id: `M${i}` }, messageTimestamp: stamp() });
      const key = { remoteJid: AMA, fromMe: false, id: `3EB0${'A'.repeat(18)}${i}` };
      assert.strictEqual(await guard.incoming(sock, { key, message: { listResponseMessage: { singleSelectReply: { selectedRowId: '5a:menu:fun' } } }, messageTimestamp: stamp() }, AMA), false);
    }
  } finally {
    guard.set(keep);
    guard._reset();
  }
});
