// v2.4.7: the smarter AI (live search, real date, exact maths, context, queue, honest limits). Every network call is faked.
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const store = require('../whatsapp/store');
const ai = require('../core/ai');
const tools = require('../core/aitools');
const aisearch = require('../core/aisearch');
const chatbot = require('../whatsapp/chatbot');

const realFetch = global.fetch;
const json = (status, body) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, text: async () => JSON.stringify(body) });
const gem = (t) => json(200, { candidates: [{ content: { parts: [{ text: t }] } }] });
const rss = (items) => ({ ok: true, status: 200, headers: { get: () => 'application/rss+xml' }, text: async () => `<rss><channel>${items.map((i) => `<item><title>${i.t}</title><link>${i.u}</link><description>${i.d || ''}</description><pubDate>${i.p || 'Tue, 08 Dec 2026 10:00:00 GMT'}</pubDate></item>`).join('')}</channel></rss>` });
const html = (t) => new Response(t, { status: 200, headers: { 'content-type': 'text/html' } });
const setKeys = (k) => { for (const n of ['gemini', 'groq', 'pollinations']) store.setApiKey(n, k[n] || ''); };
const SEARCHES = [];
// a fake internet: search feeds, one page, and Gemini. gen(systemText, bodyJson, n) decides what the model says.
async function net(gen, feeds, fn) {
  const calls = { gen: [], search: [] };
  global.fetch = async (url, opts) => {
    url = String(url);
    if (url.includes('generativelanguage')) { const b = JSON.parse(opts.body); calls.gen.push(b); return gen(b.systemInstruction.parts[0].text, b, calls.gen.length); }
    if (/bing\.com|news\.google|duckduckgo/.test(url)) { calls.search.push(url); return feeds(url); }
    if (url.startsWith('https://example.org')) return html('<p>The Nigerian naira traded at about 1,540 per dollar on the official market this week, according to the central bank report.</p>');
    throw new Error('unexpected ' + url);
  };
  try { return await fn(calls); } finally { global.fetch = realFetch; aisearch.clearCache(); }
}
const GOODFEED = () => rss([{ t: 'Naira rate today', u: 'https://example.org/naira', d: 'Naira closes at 1,540' }, { t: 'Old post', u: 'https://blog.example.net/x', d: 'old', p: 'Mon, 01 Jan 2024 10:00:00 GMT' }]);
Object.assign(ai.timing, { hedge: 200, giveUp: 3000 });

test('needsSearch: recent and changing questions yes, chat and plain questions no, Pidgin and follow-ups understood', () => {
  const y = (t, o) => assert.strictEqual(aisearch.needsSearch(t, o).need, true, t);
  const n = (t, o) => assert.strictEqual(aisearch.needsSearch(t, o).need, false, t);
  y('what is the latest iPhone?'); y('current price of bitcoin'); y('who won the match yesterday'); y('how much be dollar today'); y('wetin dey happen for Lagos');
  y('is WhatsApp down right now?'); y('best phones in 2026?');
  n('hello there'); n('what is the capital of Kenya?'); n('explain how a router works'); n('thanks');
  n('and the other one?'); y('and the other one?', { prevSearched: true });
});

test('the real date and time is always known, and relative days are worked out', () => {
  const t = tools.nowInfo(new Date('2026-12-08T10:00:00Z')).text;
  assert.match(t, /Tuesday, 8 December 2026/); assert.match(t, /Tomorrow: Wednesday, 9 December 2026/); assert.match(t, /Next Friday: Friday, 11 December 2026/);
});

test('the calculator is exact, refuses code, ignores phone numbers and dates', () => {
  assert.deepStrictEqual(tools.findMath('what is 15% of 8400')[0], { expr: '15% of 8400', value: 1260 });
  assert.strictEqual(tools.findMath('2345 x 67')[0].value, 157115);
  assert.deepStrictEqual(tools.findMath('call 0803-123-4567 on 2026-12-08'), []);
  assert.throws(() => tools.parseMath('process.exit(1)'));
  assert.throws(() => tools.parseMath('constructor'));
});

test('a current question: the AI searches, uses the results, lists real sources and drops an invented link', async () => {
  setKeys({ gemini: 'AIza-test-key-0000000000' });
  try {
    await net((sys) => gem('The naira is near 1,540 per dollar [1]. See https://fake.example/made-up for more.'), GOODFEED, async (calls) => {
      const meta = {};
      const out = await ai.chat([{ role: 'user', content: 'what is the dollar to naira rate today?' }], { smart: true, meta });
      assert.ok(calls.search.length >= 1, 'a search was made');
      assert.match(calls.gen[0].systemInstruction.parts[0].text, /WEB RESULTS/);
      assert.match(calls.gen[0].systemInstruction.parts[0].text, /Tuesday|Wednesday|Thursday|Monday|Friday|Saturday|Sunday/, 'the date is given');
      assert.match(calls.gen[0].systemInstruction.parts[0].text, /central bank report/, 'the page text was read');
      assert.ok(!/fake\.example/.test(out), 'an invented link is removed');
      assert.match(out, /Sources:\n\[1\] example\.org - https:\/\/example\.org\/naira/);
      assert.strictEqual(meta.searched, true);
    });
  } finally { setKeys({}); }
});

test('a simple question does not search and shows no sources', async () => {
  setKeys({ gemini: 'AIza-test-key-0000000000' });
  try {
    await net(() => gem('Nairobi.'), () => { throw new Error('no search expected'); }, async (calls) => {
      const out = await ai.chat([{ role: 'user', content: 'what is the capital of Kenya?' }], { smart: true });
      assert.strictEqual(out, 'Nairobi.'); assert.strictEqual(calls.search.length, 0); assert.ok(!/Sources/.test(out));
    });
  } finally { setKeys({}); }
});

test('search failure on a changing fact: the model is NOT asked, the answer says it could not verify (no guessing)', async () => {
  setKeys({ gemini: 'AIza-test-key-0000000000' });
  try {
    await net(() => gem('It is iOS 20.'), () => json(503, {}), async (calls) => {
      const out = await ai.chat([{ role: 'user', content: 'latest dollar rate today' }], { smart: true });
      assert.strictEqual(calls.gen.length, 0, 'no model guess');
      assert.match(out, /could not check this/); assert.ok(!/iOS 20/.test(out));
    });
  } finally { setKeys({}); }
});

test('software and device questions are always searched, even without words like latest (the "iOS 20" bug)', async () => {
  setKeys({ gemini: 'AIza-test-key-0000000000' });
  try {
    await net(() => gem('iOS 26.1 is the newest release listed [1].'), () => rss([{ t: 'iOS release notes', u: 'https://developer.apple.com/news/releases/', d: 'iOS 26.1' }]), async (calls) => {
      const out = await ai.chat([{ role: 'user', content: 'what is the iOS version for \u{1F4F2}' }], { smart: true });
      assert.ok(calls.search.length >= 1, 'searched');
      const sys = calls.gen[0].systemInstruction.parts[0].text;
      assert.match(sys, /never treat today.s date as proof/); assert.match(sys, /Never invent version numbers/);
      assert.ok(!/%F0%9F/.test(calls.search[0]), 'no emoji in the search');
      assert.match(out, /Sources:\n\[1\] developer\.apple\.com/);
    });
  } finally { setKeys({}); }
});

test('the model can ask for a search itself; a fake "I searched" claim without a search is flagged', async () => {
  setKeys({ gemini: 'AIza-test-key-0000000000' });
  try {
    await net((sys, b, n) => gem(n === 1 ? '[[SEARCH: naira dollar rate]]' : 'About 1,540 [1].'), GOODFEED, async (calls) => {
      const out = await ai.chat([{ role: 'user', content: 'tell me about the Nigerian currency situation' }], { smart: true });
      assert.strictEqual(calls.gen.length, 2); assert.match(out, /1,540 \[1\]/); assert.match(out, /Sources:/); assert.ok(!/\[\[/.test(out));
    });
    await net(() => gem('I just searched online and it is fine.'), () => { throw new Error('x'); }, async () => {
      const out = await ai.chat([{ role: 'user', content: 'what is a verb?' }], { smart: true });
      assert.match(out, /No live search was done/);
    });
  } finally { setKeys({}); }
});

test('exact maths is given to the model, and hard questions get thinking room', async () => {
  setKeys({ gemini: 'AIza-test-key-0000000000' });
  try {
    await net(() => gem('Answer is 1260.'), () => { throw new Error('x'); }, async (calls) => {
      await ai.chat([{ role: 'user', content: 'if I pay 15% of 8400 as tax, what remains for me afterwards?' }], { smart: true });
      assert.match(calls.gen[0].systemInstruction.parts[0].text, /15% of 8400 = 1260/);
      assert.ok(calls.gen[0].generationConfig.maxOutputTokens >= 3000, 'more room for a deep question');
    });
  } finally { setKeys({}); }
});

test('a follow-up after a searched answer is searched again with the words of the earlier question', async () => {
  setKeys({ gemini: 'AIza-test-key-0000000000' });
  const jid = '2347000000001@s.whatsapp.net';
  try {
    await net(() => gem('Answer one [1].'), () => rss([{ t: 'Samsung latest phone price', u: 'https://example.org/samsung', d: 'Samsung phone price' }]), async (calls) => {
      await chatbot.converse({ jid, ask: 'what is the latest Samsung phone?' });
      const first = calls.search.length;
      await chatbot.converse({ jid, ask: 'and its price?' });
      assert.ok(calls.search.length > first, 'searched again');
      assert.match(decodeURIComponent(calls.search[calls.search.length - 1]), /Samsung/);
      const sent = calls.gen[calls.gen.length - 1].contents.map((c) => c.parts[0].text).join('|');
      assert.match(sent, /latest Samsung phone/, 'the earlier turn is in the context');
    });
  } finally { setKeys({}); chatbot.forget(jid); }
});

test('context: long chats keep the newest messages and a note of the old questions; chats never mix', async () => {
  const hist = Array.from({ length: 24 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `${i % 2 ? 'a' : 'q'}${i} ` + 'x'.repeat(900) }));
  const ctx = chatbot.contextFor(hist);
  assert.strictEqual(ctx[0].role, 'user'); assert.match(ctx[0].content, /Earlier in this chat/); assert.ok(ctx.reduce((n, m) => n + m.content.length, 0) < 11000);
  assert.match(ctx[ctx.length - 1].content, /^a23/);
  setKeys({ gemini: 'AIza-test-key-0000000000' });
  try {
    await net(() => gem('ok'), () => { throw new Error('x'); }, async (calls) => {
      await chatbot.converse({ jid: 'A@s.whatsapp.net', ask: 'my secret word is pineapple' });
      await chatbot.converse({ jid: 'B@s.whatsapp.net', ask: 'hello friend' });
      assert.ok(!JSON.stringify(calls.gen[1].contents).includes('pineapple'), 'another chat never sees it');
    });
  } finally { setKeys({}); chatbot.forget('A@s.whatsapp.net'); chatbot.forget('B@s.whatsapp.net'); }
});

test('two messages in one chat are answered one after the other; a repeated delivery is answered once', async () => {
  setKeys({ gemini: 'AIza-test-key-0000000000' });
  store.setAuto('chatbot', { on: true, scope: 'all', chats: [] });
  const jid = '2347000000002@s.whatsapp.net';
  const sent = [];
  const sock = { sendMessage: async (j, c) => { sent.push(c.text); return {}; } };
  try {
    await net((s, b) => new Promise((r) => setTimeout(() => r(gem(`re: ${b.contents[b.contents.length - 1].parts[0].text}`)), 60)), () => { throw new Error('x'); }, async (calls) => {
      const m = (id, t) => ({ key: { remoteJid: jid, id, fromMe: false }, message: { conversation: t }, pushName: 'Ada' });
      const a = chatbot.maybeReply({ sock, msg: m('D1', 'first'), jid, text: 'first', botIds: [] });
      await new Promise((r) => setTimeout(r, 5));
      const dup = chatbot.maybeReply({ sock, msg: m('D1', 'first'), jid, text: 'first', botIds: [] });
      await Promise.all([a, dup]);
      assert.deepStrictEqual(sent, ['re: first'], 'answered once');
      const hist = JSON.parse(JSON.stringify(calls.gen[0].contents));
      assert.strictEqual(hist.length, 1);
    });
  } finally { setKeys({}); store.setAuto('chatbot', { on: false, scope: 'dms', chats: [] }); chatbot.forget(jid); }
});

test('many chats at once: only a few AI requests run together, all are answered', async () => {
  setKeys({ gemini: 'AIza-test-key-0000000000' });
  ai.LIMIT.parallel = 2;
  let live = 0; let peak = 0;
  try {
    await net(async () => { live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 40)); live--; return gem('fine'); }, () => { throw new Error('x'); }, async () => {
      const out = await Promise.all(Array.from({ length: 6 }, (_, i) => ai.chat([{ role: 'user', content: `hello ${i}` }], { smart: true })));
      assert.strictEqual(out.length, 6); assert.ok(peak <= 2, `peak ${peak}`);
    });
  } finally { ai.LIMIT.parallel = 4; setKeys({}); }
});

test('a weaker free fallback answering a hard question is admitted', async () => {
  setKeys({ gemini: 'AIza-test-key-0000000000' });
  try {
    global.fetch = async (url) => {
      url = String(url);
      if (url.includes('generativelanguage')) return json(500, { error: { message: 'boom' } });
      if (url.includes('pollinations')) return json(200, { choices: [{ message: { content: 'Try restarting the router.' } }] });
      throw new Error('unexpected ' + url);
    };
    const out = await ai.chat([{ role: 'user', content: 'my wifi is not working, how do I fix the router?' }], { smart: true });
    assert.match(out, /basic fallback service/);
  } finally { global.fetch = realFetch; setKeys({}); }
});

test('search results are cached, and only public web addresses are read', async () => {
  await net(() => gem('x'), GOODFEED, async (calls) => {
    await aisearch.search('naira rate'); const afterFirst = calls.search.length;
    await aisearch.search('naira rate');
    assert.strictEqual(calls.search.length, afterFirst, 'the second look came from the cache');
  });
  for (const u of ['http://localhost:8080/x', 'http://127.0.0.1/x', 'http://169.254.169.254/latest', 'http://192.168.1.1/', 'file:///etc/passwd', 'http://intranet/']) assert.strictEqual(aisearch.publicUrl(u), false, u);
  assert.strictEqual(aisearch.publicUrl('https://www.bbc.com/news'), true);
  assert.strictEqual(aisearch.parseRss('<item><title>x</title><link>http://10.0.0.1/a</link></item>', 'T').length, 0);
});

test('feeds: DuckDuckGo pages are read, adverts skipped, and a dead first service falls through to the next', async () => {
  const ddg = '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.reuters.com%2Fa&rut=1">Reuters story</a><a class="result__snippet">Fresh news</a>';
  assert.strictEqual(aisearch.parseDdgHtml(ddg)[0].url, 'https://www.reuters.com/a');
  await net(() => gem('x'), (url) => (/bing/.test(url) ? json(503, {}) : { ok: true, status: 200, headers: { get: () => 'text/html' }, text: async () => ddg }), async (calls) => {
    const r = await aisearch.search('some news');
    assert.strictEqual(r.results[0].url, 'https://www.reuters.com/a'); assert.ok(calls.search.length >= 2);
  });
});

test('the old AI path (other commands) is unchanged: no search, no date block', async () => {
  setKeys({ gemini: 'AIza-test-key-0000000000' });
  try {
    await net(() => gem('Hi'), () => { throw new Error('x'); }, async (calls) => {
      assert.strictEqual(await ai.chat([{ role: 'user', content: 'latest news today' }]), 'Hi');
      assert.strictEqual(calls.search.length, 0);
    });
  } finally { setKeys({}); }
});

test('sources are shown only when the answer used them; irrelevant results and bare front pages are dropped', async () => {
  setKeys({ gemini: 'AIza-test-key-0000000000' });
  try {
    // the model does not cite anything: no Sources line, no random link
    await net(() => gem('I could not confirm that from the results.'), GOODFEED, async () => {
      const out = await ai.chat([{ role: 'user', content: 'what is the dollar to naira rate today?' }], { smart: true });
      assert.ok(!/Sources|https?:\/\//.test(out), out);
    });
    // results that do not match the question, or are only a front page, never reach the AI; nothing left = could not verify
    await net(() => gem('should not be asked'), () => rss([{ t: 'Cheap shoes sale', u: 'https://shop.example.com/a', d: 'buy now' }, { t: 'Naira rate home', u: 'https://example.org/', d: 'naira rate' }]), async (calls) => {
      const out = await ai.chat([{ role: 'user', content: 'what is the dollar to naira rate today?' }], { smart: true });
      assert.ok(calls.gen.length <= 1, 'at most the one call that writes a better search query'); assert.match(out, /none of the pages/); assert.ok(!/https?:\/\//.test(out));
    });
  } finally { setKeys({}); }
});

test('everyday sentences with words like office, windows, switch do not start a search', () => {
  for (const t of ['I switch off the office windows at night', 'who is the champion of my heart', 'the java code is wrong', 'how do I reset my iPhone']) assert.strictEqual(aisearch.needsSearch(t).need, false, t);
});

test('the page sentences that answer the question are chosen, not just the top of the page', () => {
  const page = 'Welcome to our site. We love phones and tea today. ' + 'Cookie settings apply here for everyone. '.repeat(40) + 'iOS 26.2 was released on 12 December 2026 for all supported iPhones. Contact us for more help.';
  const out = aisearch.bestSentences(page, ['ios', 'version']);
  assert.match(out, /iOS 26\.2 was released on 12 December 2026/); assert.ok(out.length < 1700);
});

test('a version question is answered confidently from a result that states it, using the page text', async () => {
  setKeys({ gemini: 'AIza-test-key-0000000000' });
  try {
    await net((sys) => gem('iOS 26.2 is the newest version, released 12 December 2026 [1].'), () => rss([{ t: 'iOS 26.2 release notes', u: 'https://example.org/ios', d: 'iOS 26.2 update' }]), async (calls) => {
      const out = await ai.chat([{ role: 'user', content: 'what is the iOS version' }], { smart: true });
      const sys = calls.gen[0].systemInstruction.parts[0].text;
      assert.match(sys, /give it plainly and confidently/);
      assert.ok(calls.search.length >= 2, 'two feeds and a second, official-notes search');
      assert.match(out, /iOS 26\.2/); assert.match(out, /Sources:\n\[1\] example\.org/);
    });
  } finally { setKeys({}); }
});

test('a space after the prefix still runs the command, but plain chat with a prefix stays chat', () => {
  const { isCommandText } = require('../whatsapp/utils');
  const known = (w) => ['menu', 'ai', 'help'].includes(w);
  assert.ok(isCommandText('/menu', '/', known)); assert.ok(isCommandText('/ menu', '/', known)); assert.ok(isCommandText('.  ai what is x', '.', known));
  assert.ok(!isCommandText('. hello there', '.', known)); assert.ok(!isCommandText('...', '.', known)); assert.ok(!isCommandText('/ ', '/', known)); assert.ok(!isCommandText('/', '/', known));
});

test('reading a huge, messy web page never freezes the bot (it takes a moment, not seconds)', () => {
  const junk = '<link rel="x" href="a"><path d="M0"><nav-item><header-x>'.repeat(4000) + '<script>var a=1;</script><p>iOS 26.2 was released on 12 December 2026 for all supported iPhones today.</p><nav>menu</nav>';
  const t0 = Date.now();
  const text = aisearch.pageToText(junk);
  assert.ok(Date.now() - t0 < 300, `took ${Date.now() - t0} ms`);
  assert.match(text, /iOS 26\.2 was released/); assert.ok(!/var a=1/.test(text));
});
