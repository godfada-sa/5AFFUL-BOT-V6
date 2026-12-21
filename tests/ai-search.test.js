// v2.5.1: web search repair. Every network call is faked, but the faked internet answers like the real services do
// (status codes, block pages, RSS, JSON), and the tests check what REALLY happened: which requests were made, with what identity,
// what the model received, and what the diagnostics recorded.
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const store = require('../whatsapp/store');
const ai = require('../core/ai');
const aisearch = require('../core/aisearch');
const aidata = require('../core/aidata');
const { BROWSER_UA } = require('../core/aihttp');

const realFetch = global.fetch;
const res = (status, body, type = 'application/json') => ({ ok: status >= 200 && status < 300, status, headers: { get: () => type }, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
const gem = (t) => res(200, { candidates: [{ content: { parts: [{ text: t }] } }] });
const rss = (items) => res(200, `<rss><channel>${items.map((i) => `<item><title>${i.t}</title><link>${i.u}</link><description>${i.d || ''}</description><pubDate>${i.p || 'Tue, 08 Dec 2026 10:00:00 GMT'}</pubDate></item>`).join('')}</channel></rss>`, 'application/rss+xml');
const setKeys = (k) => { for (const n of ['gemini', 'groq', 'pollinations']) store.setApiKey(n, k[n] || ''); };
const KEY = { gemini: 'AIza-test-key-0000000000' };
Object.assign(ai.timing, { hedge: 200, giveUp: 3000 });

const EOL_ALL = ['ios', 'android', 'nodejs', 'python', 'windows'];
const EOL = {
  ios: [{ cycle: '26', latest: '26.2', latestReleaseDate: '2026-12-01', releaseDate: '2025-09-15', eol: false, lts: false }, { cycle: '18', latest: '18.7.7', latestReleaseDate: '2026-03-24', releaseDate: '2024-09-16', eol: false, lts: false }],
  nodejs: [{ cycle: '24', latest: '24.11.0', latestReleaseDate: '2026-10-28', releaseDate: '2025-05-06', eol: '2028-04-30', lts: '2025-10-28' }],
  android: [{ cycle: '16', latest: '16', latestReleaseDate: '2025-06-10', releaseDate: '2025-06-10', eol: false, lts: false }],
};
// a fake internet. handlers can be replaced per test. every request is recorded with its headers.
async function internet(over, fn) {
  const log = [];
  const h = {
    gemini: () => gem('ok'),
    feeds: () => rss([{ t: 'iOS 26.2 release notes', u: 'https://example.org/ios', d: 'iOS 26.2 is available' }]),
    eol: (url) => (/all\.json/.test(url) ? res(200, EOL_ALL) : EOL[url.match(/api\/(\w+)\.json/)?.[1]] ? res(200, EOL[url.match(/api\/(\w+)\.json/)[1]]) : res(404, {})),
    rates: () => res(200, { result: 'success', time_last_update_utc: 'Wed, 09 Dec 2026 00:00:01 +0000', rates: { USD: 1, NGN: 1540.5, GBP: 0.79, EUR: 0.86 } }),
    page: () => new Response('<p>iOS 26.2 was released on 1 December 2026 for all supported iPhones.</p>', { status: 200, headers: { 'content-type': 'text/html' } }),
    ...over,
  };
  global.fetch = async (url, opts = {}) => {
    url = String(url);
    log.push({ url, headers: opts.headers || {}, body: opts.body });
    if (url.includes('generativelanguage')) return h.gemini(JSON.parse(opts.body), log.filter((l) => l.url.includes('generativelanguage')).length);
    if (/bing\.com|news\.google|duckduckgo/.test(url)) return h.feeds(url);
    if (url.includes('endoflife.date')) return h.eol(url);
    if (url.includes('er-api.com')) return h.rates(url);
    if (url.startsWith('https://example.org')) return h.page(url);
    throw new Error('unexpected ' + url);
  };
  aisearch.clearCache(); aidata.clearCache();
  try { return await fn(log); } finally { global.fetch = realFetch; aisearch.clearCache(); aidata.clearCache(); }
}
const sysOf = (b) => b.systemInstruction.parts[0].text;
const ask = (text, meta = {}, o = {}) => ai.chat([{ role: 'user', content: text }], { smart: true, meta, ...o });

test('search requests look like a normal browser, not like a bot', async () => {
  setKeys(KEY);
  try {
    await internet({}, async (log) => {
      await ask("what's the latest iOS for iPhone");
      const feeds = log.filter((l) => /bing|duckduckgo|news\.google/.test(l.url));
      assert.ok(feeds.length >= 2);
      for (const f of feeds) { assert.strictEqual(f.headers['User-Agent'], BROWSER_UA); assert.ok(!/5AFFUL V6/.test(f.headers['User-Agent'])); assert.ok(f.headers['Accept-Language']); }
    });
  } finally { setKeys({}); }
});

test('a block page or a quiet HTTP 202 is reported as BLOCKED, never as a good empty answer; the next service is used', async () => {
  const trace = { feeds: [], adapters: [] };
  await internet({ feeds: (url) => (/duckduckgo/.test(url) ? res(202, '<html>anomaly: unusual traffic detected</html>', 'text/html') : /bing/.test(url) ? res(403, 'Access denied') : rss([{ t: 'Naira rate news', u: 'https://example.org/n', d: 'naira rate' }])) }, async () => {
    const r = await aisearch.search('naira rate', { trace });
    assert.strictEqual(r.results[0].source, 'Google News');
  });
  const bing = trace.feeds.find((f) => f.feed === 'bing'); const ddg = trace.feeds.find((f) => f.feed === 'duckduckgo');
  assert.strictEqual(bing.status, 403); assert.ok(bing.blocked); assert.strictEqual(ddg.status, 202); assert.strictEqual(ddg.count, 0);
});

test('1. latest iOS: the official release list is fetched and given to the model even when EVERY search engine is down', async () => {
  setKeys(KEY);
  try {
    await internet({ feeds: () => res(503, 'down'), gemini: () => gem('The newest stable iOS is 26.2, released 1 December 2026 [1].') }, async (log) => {
      const meta = {};
      const out = await ask("what's the latest iOS version for iPhone", meta);
      const gen = log.filter((l) => l.url.includes('generativelanguage')).map((l) => JSON.parse(l.body));
      assert.strictEqual(gen.length, 1, 'the model was asked once, with evidence');
      assert.match(sysOf(gen[0]), /version line 26: latest 26\.2 \(released 2026-12-01\)/); assert.match(sysOf(gen[0]), /STABLE public releases only/);
      assert.match(out, /26\.2/); assert.match(out, /Sources:\n\[1\] endoflife\.date - https:\/\/endoflife\.date\/ios/);
      assert.strictEqual(meta.searched, true);
    });
  } finally { setKeys({}); }
});

test('7. latest Node.js: matched to the right product from the live product list, nothing hardcoded for it', async () => {
  setKeys(KEY);
  try {
    await internet({ gemini: () => gem('Node.js 24.11.0 is the newest, an LTS release [1].') }, async (log) => {
      const out = await ask("what's the latest version of Node.js");
      assert.ok(log.some((l) => /api\/nodejs\.json/.test(l.url)), 'the nodejs list was fetched');
      assert.ok(log.some((l) => /api\/all\.json/.test(l.url)), 'the product list was fetched');
      assert.match(out, /24\.11\.0/); assert.match(out, /endoflife\.date\/nodejs/);
    });
  } finally { setKeys({}); }
});

test('2. latest Android: matched from the list', async () => {
  setKeys(KEY);
  try {
    await internet({ gemini: () => gem('Android 16 [1].') }, async (log) => {
      await ask("what's the latest Android version");
      assert.ok(log.some((l) => /api\/android\.json/.test(l.url)));
    });
  } finally { setKeys({}); }
});

test('5. dollar to naira: the real rate is fetched, calculated and labelled as a reference rate with its date', async () => {
  setKeys(KEY);
  try {
    await internet({ feeds: () => rss([{ t: 'Dollar to naira rate today', u: 'https://example.org/fx', d: 'naira dollar rate' }]), gemini: () => gem('1 USD is about 1,540.5 NGN on the reference rate [1].') }, async (log) => {
      const meta = {};
      const out = await ask('what is the current dollar to naira exchange rate', meta);
      const gen = JSON.parse(log.find((l) => l.url.includes('generativelanguage')).body);
      assert.match(sysOf(gen), /1 USD = 1,540\.5 NGN/); assert.match(sysOf(gen), /Banks, the official market and street/);
      assert.match(out, /Sources:/);
    });
  } finally { setKeys({}); }
});

test('exchange pairs: amounts, "naira rate" alone, and non-money sentences', () => {
  assert.deepStrictEqual(aidata.pair('100 dollars in naira'), { from: 'USD', to: 'NGN', amount: 100 });
  assert.deepStrictEqual(aidata.pair('naira rate today'), { from: 'USD', to: 'NGN', amount: 1 });
  assert.deepStrictEqual(aidata.pair('pounds to naira'), { from: 'GBP', to: 'NGN', amount: 1 });
  assert.strictEqual(aidata.pair('hello there'), null);
});

test('6. latest features in WhatsApp: no data adapter applies, the web search is used and its results reach the model', async () => {
  setKeys(KEY);
  try {
    await internet({ feeds: () => rss([{ t: 'WhatsApp new features this month', u: 'https://example.org/wa', d: 'WhatsApp adds new features' }]), gemini: () => gem('WhatsApp added new features [1].') }, async (log) => {
      const meta = {}; const out = await ask('what are the latest features in WhatsApp', meta);
      assert.ok(!log.some((l) => /endoflife\.date\/api\/(?!all)\w+\.json/.test(l.url)), 'no product page asked for (only the product list was checked)');
      const gen = JSON.parse(log.find((l) => l.url.includes('generativelanguage')).body);
      assert.match(sysOf(gen), /WEB RESULTS/); assert.match(sysOf(gen), /WhatsApp new features this month/);
      assert.match(out, /Sources:\n\[1\] example\.org/);
    });
  } finally { setKeys({}); }
});

test('3, 4, 8. news, sports and AI developments: each is searched (news feeds first), results reach the model, sources are shown', async () => {
  setKeys(KEY);
  try {
    for (const [q, title] of [['what are the latest technology news today', 'Tech news today'], ['who won the latest major football match', 'Football match result'], ['what happened in the latest major AI developments', 'Major AI developments this week']]) {
      await internet({ feeds: () => rss([{ t: title, u: 'https://example.org/story', d: `${title} summary` }]), gemini: () => gem(`${title} [1].`) }, async (log) => {
        const meta = {}; const out = await ask(q, meta);
        assert.strictEqual(meta.searched, true, q);
        assert.ok(log.filter((l) => /bing|duckduckgo|news\.google/.test(l.url)).length >= 2, q);
        const gen = JSON.parse(log.find((l) => l.url.includes('generativelanguage')).body);
        assert.match(sysOf(gen), new RegExp(title), q); assert.match(out, /Sources:/, q);
        assert.ok(/news\.google/.test(log.find((l) => /bing|duckduckgo|news\.google/.test(l.url)).url) || !/news|happened/.test(q), 'news questions ask Google News first');
      });
    }
  } finally { setKeys({}); }
});

test('a first search that finds nothing useful is retried with a better query written by the model', async () => {
  setKeys(KEY);
  try {
    await internet({
      feeds: (url) => (/xiaomi%2017/i.test(url) ? rss([{ t: 'Xiaomi 17 specifications', u: 'https://example.org/x17', d: 'Xiaomi 17 specifications battery' }]) : rss([{ t: 'Cheap shoes', u: 'https://example.org/shoes', d: 'buy shoes' }])),
      gemini: (b, n) => gem(n === 1 ? 'Xiaomi 17 specs' : 'The Xiaomi 17 has a big battery [1].'),
    }, async (log) => {
      const meta = {}; const out = await ask('what is the battery of the latest xiaomi phone', meta);
      const feeds = log.filter((l) => /bing/.test(l.url)).map((l) => decodeURIComponent(l.url));
      assert.ok(feeds.length >= 2 && /Xiaomi 17 specs/.test(feeds[feeds.length - 1]), feeds.join(' | '));
      assert.match(out, /battery/); assert.match(out, /Sources:/);
    });
  } finally { setKeys({}); }
});

test('an answer that says "could not confirm" although evidence exists triggers one more search, then a new answer', async () => {
  setKeys(KEY);
  try {
    await internet({ gemini: (b, n) => gem(n === 1 ? "I couldn't confirm the version from these results." : n === 2 ? 'iOS 26.2 release notes' : 'iOS 26.2 is the newest stable release [1].') }, async (log) => {
      const meta = {}; const out = await ask('which iphone os is newest', meta);
      const gens = log.filter((l) => l.url.includes('generativelanguage')).length;
      assert.ok(gens >= 3, `model calls ${gens}`); assert.match(out, /26\.2 is the newest stable/);
    });
  } finally { setKeys({}); }
});

test('technical failure and "nothing found" are told apart, and nothing is invented in either case', async () => {
  setKeys(KEY);
  try {
    await internet({ feeds: () => res(503, 'down'), eol: () => res(500, {}), gemini: () => gem('it is iOS 99') }, async (log) => {
      const out = await ask('what is the latest iOS version');
      assert.match(out, /live web search is not responding/); assert.ok(!/iOS 99/.test(out));
      assert.strictEqual(log.filter((l) => l.url.includes('generativelanguage')).length, 0, 'the model is not asked to guess');
    });
    await internet({ feeds: () => rss([{ t: 'Unrelated gardening tips', u: 'https://example.org/g', d: 'roses' }]), eol: () => res(404, {}), gemini: () => gem('qzx') }, async () => {
      const out = await ask('what is the latest version of Photoshop');
      assert.match(out, /none of the pages/); assert.ok(!/live web search is not responding/.test(out));
    });
  } finally { setKeys({}); }
});

test('empty results, malformed results and a timeout do not crash and are reported in the diagnostics', async () => {
  const trace = { feeds: [], adapters: [] };
  await internet({ feeds: (url) => (/bing/.test(url) ? res(200, '<html>not rss</html>', 'text/html') : /news\.google/.test(url) ? Promise.reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' })) : res(200, '<rss></rss>')) }, async () => {
    await assert.rejects(aisearch.search('whatever words here', { trace }), (e) => e.kind === 'empty' || e.kind === 'unavailable');
  });
  const bing = trace.feeds.find((f) => f.feed === 'bing');
  assert.strictEqual(bing.status, 200); assert.strictEqual(bing.count, 0); assert.match(bing.note, /no results could be read/);
  assert.ok(trace.feeds.some((f) => /timeout/.test(f.note)));
});

test('invalid or missing AI keys: the answer path fails cleanly with a reason (no crash, no invented answer)', async () => {
  setKeys({ gemini: 'AIza-bad-key-0000000000' });
  try {
    await internet({ gemini: () => res(403, { error: { message: 'API key not valid' } }) }, async () => {
      await ask("what's the latest iOS version for iPhone").then(
        (out) => assert.ok(!/iOS 2\d/.test(out) || /26\.2/.test(out)), // an answer (from the free fallback) may only come from the evidence
        (err) => assert.ok(err.message.length > 0)
      );
    });
  } finally { setKeys({}); }
});

test('diagnostics record what happened for each question: trigger, query, feed status, counts, model, evidence use (no keys)', async () => {
  setKeys(KEY);
  try {
    await internet({ gemini: () => gem('26.2 [1].') }, async () => {
      aisearch.diag.length = 0;
      await ask("what's the latest iOS for iPhone");
      const d = aisearch.diag[aisearch.diag.length - 1];
      assert.strictEqual(d.triggered, true); assert.strictEqual(d.reason, 'recent'); assert.ok(d.query); assert.ok(d.feeds.length >= 2);
      assert.ok(d.feeds.every((f) => 'status' in f && 'count' in f && 'ms' in f)); assert.ok(d.adapters.some((a) => /endoflife/.test(a.adapter)));
      assert.ok(d.results >= 1 && d.relevant >= 1 && d.structured >= 1); assert.strictEqual(d.service, 'Gemini'); assert.strictEqual(d.cited, true);
      assert.ok(!JSON.stringify(d).includes('AIza'), 'no key in the diagnostics');
    });
  } finally { setKeys({}); }
});

test('the search cache is not changed by the people who use it', async () => {
  await internet({}, async () => {
    const a = await aisearch.evidence('iOS release notes', { question: 'x' });
    a.results.length = 0;
    const b = await aisearch.evidence('iOS release notes', { question: 'x' });
    assert.ok(b.results.length >= 1);
  });
});
