// v2.5.8: the research engine, tested through the REAL path of a WhatsApp message (handler -> .ai command -> chat memory -> planner ->
// searches, store lookups, page reading -> model -> answer). The internet and the AI model are faked, but they behave like the real ones:
// search engines that block us, an APK mirror with an OLD version, a stale Wikipedia page, stores that have the app or do not.
// The fake model can only answer from what it is GIVEN: if the evidence does not reach it, it says "could not confirm" and the test fails.
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const baileys = require('../core/baileys');
const store = require('../whatsapp/store');
const handler = require('../whatsapp/handler');
const chatbot = require('../whatsapp/chatbot');
const ai = require('../core/ai');
const aisearch = require('../core/aisearch');
const aidata = require('../core/aidata');
const aistores = require('../core/aistores');

baileys.setForTests({});
console.log = () => {};
Object.assign(ai.timing, { hedge: 500, giveUp: 5000 });

const OWNER = '27800000001@s.whatsapp.net';
const sent = [];
const sock = { user: { id: '27899999999:1@s.whatsapp.net', lid: '999888777:1@lid' }, sendMessage: async (j, c, o) => { sent.push({ j, c, o }); return { key: { id: `K${sent.length}` } }; }, sendPresenceUpdate: async () => {}, presenceSubscribe: async () => {}, readMessages: async () => {} };
let n = 0;
const dm = (who, text) => ({ key: { remoteJid: who, id: `R${++n}`, fromMe: false }, message: { conversation: text }, messageTimestamp: Math.floor(Date.now() / 1000) });
const settle = async () => { await handler.idle(); await new Promise((r) => setTimeout(r, 60)); };
const KEY = 'AIza-test-key-0000000000';
const realFetch = global.fetch;

const R = (status, body, type = 'application/json') => ({ ok: status >= 200 && status < 300, status, headers: { get: () => type }, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
const rss = (items) => R(200, `<rss><channel>${items.map((i) => `<item><title>${i.t}</title><link>${i.u}</link><description>${i.d || i.t}</description><pubDate>${i.p || 'Thu, 10 Dec 2026 08:00:00 GMT'}</pubDate></item>`).join('')}</channel></rss>`, 'application/rss+xml');
const page = (text) => new Response(`<html><body><p>${text}</p></body></html>`, { status: 200, headers: { 'content-type': 'text/html' } });

// ---- the fake internet
const ts = Math.floor(Date.UTC(2026, 11, 3) / 1000);
const playData = (version) => { const a = new Array(155).fill(null); a[0] = ['OneState RP']; a[68] = ['OneState Labs Ltd', null, '12345']; a[77] = ['com.onestate.rp']; a[140] = version ? [[[version]]] : null; a[145] = [['Dec 3, 2026', [ts, 0]]]; return [null, [null, null, a]]; };
const playHtml = (version) => `<html><head><meta property="og:title" content="OneState RP - Apps on Google Play"></head><body><script>AF_initDataCallback({key: 'ds:5', hash: '9', data:${JSON.stringify(playData(version))}, sideChannel: {}});</script></body></html>`;
const EOL = { all: ['ios', 'android', 'nodejs', 'samsung-mobile'], ios: [{ cycle: '26', latest: '26.2', latestReleaseDate: '2026-12-01', releaseDate: '2025-09-15', eol: false }], android: [{ cycle: '17', latest: '17', latestReleaseDate: '2026-06-10', releaseDate: '2026-06-10', eol: false }] };
const world = { play: { version: '2.3.1' }, itunes: { ng: [{ trackName: 'OneState RP', version: '2.1.0', currentVersionReleaseDate: '2026-12-02T10:00:00Z', sellerName: 'OneState Labs Ltd', bundleId: 'com.onestate.rp', trackViewUrl: 'https://apps.apple.com/ng/app/onestate-rp/id123456789?uo=4', minimumOsVersion: '16.0', formattedPrice: 'Free' }] }, searchDown: false, log: [] };

function searchResults(q) {
  q = decodeURIComponent(q).toLowerCase();
  if (/s26|iphone 17/.test(q)) return [{ t: 'iPhone 17 Pro Max vs Galaxy S26 Ultra: camera comparison', u: 'https://www.gsmarena.com/compare-iphone-17-pro-max-vs-galaxy-s26-ultra.php' }, { t: 'Samsung Galaxy S26 Ultra review', u: 'https://www.notebookcheck.net/galaxy-s26-ultra-review.html' }];
  if (/one ?ui|samsung/.test(q)) return [{ t: 'One UI 9.0 Update Notice', u: 'https://www.samsung.com/hk_en/support/newsalert/129982/' }, { t: 'Samsung releases stable One UI 9.0 update for Galaxy A27', u: 'https://www.sammobile.com/news/samsung-releases-stable-one-ui-9-0-update-galaxy-a27/' }, { t: 'One UI - Wikipedia', u: 'https://en.wikipedia.org/wiki/One_UI' }];
  if (/onestate/.test(q)) return [{ t: 'OneState RP - Apps on Google Play', u: 'https://play.google.com/store/apps/details?id=com.onestate.rp' }, { t: 'OneState RP APK 1.4.3 download - APKPure', u: 'https://apkpure.com/onestate-rp/com.onestate.rp' }, { t: 'OneState RP official site', u: 'https://onestaterp.example/download' }];
  if (/ios|iphone|apple/.test(q)) return [{ t: 'Apple security releases', u: 'https://support.apple.com/en-us/100100' }];
  if (/android/.test(q)) return [{ t: 'Android versions', u: 'https://developer.android.com/about/versions' }];
  if (/node/.test(q)) return [{ t: 'Node.js downloads', u: 'https://nodejs.org/en/download' }];
  if (/whatsapp/.test(q)) return [{ t: 'WhatsApp rolls out new features this month', u: 'https://wabetainfo.com/whatsapp-rolls-out-new-features/' }];
  if (/news|technology|tech/.test(q)) return [{ t: 'Tech news today: major technology headlines', u: 'https://techcabal.com/2026/12/10/tech-news-today/' }];
  return [{ t: `Result for ${q}`, u: 'https://blog.example.net/post' }];
}
const PAGES = {
  'www.gsmarena.com/compare-iphone-17-pro-max-vs-galaxy-s26-ultra.php': 'iPhone 17 Pro Max camera: 48 MP main, 48 MP ultrawide, 48 MP 5x telephoto. Galaxy S26 Ultra camera: 200 MP main, 50 MP ultrawide, 50 MP 5x telephoto, 10 MP 3x telephoto. Display: iPhone 17 Pro Max 6.9 inch 120 Hz. Galaxy S26 Ultra 6.9 inch 120 Hz. Battery: 5000 mAh on the Galaxy S26 Ultra.',
  'www.notebookcheck.net/galaxy-s26-ultra-review.html': 'Galaxy S26 Ultra review: the camera system is the most versatile on any phone, with strong zoom.',
  'support.apple.com/en-us/100100': 'Apple security releases. iOS 26.2 and iPadOS 26.2 were released on 1 Dec 2026. iOS 26.1 was released on 3 Nov 2026.',
  'developer.android.com/about/versions': 'Android 17 is the current stable release, released on 10 Jun 2026. Android 18 is in developer preview.',
  'nodejs.org/en/download': 'Download Node.js. Node.js 24.11.0 is the current LTS release.',
  'www.samsung.com/hk_en/support/newsalert/129982/': 'One UI 9.0 Update Notice, Oct 28, 2026. We would like to inform Galaxy customers about the One UI 9.0 upgrade, which is based on Android 17.',
  'www.sammobile.com/news/samsung-releases-stable-one-ui-9-0-update-galaxy-a27/': 'Samsung has released the stable version of One UI 9.0 (Android 17) for the Galaxy A27. This ends the beta program.',
  'en.wikipedia.org/wiki/One_UI': 'One UI is a software overlay by Samsung. The latest version, One UI 7, was released on January 22, 2025.',
  'apkpure.com/onestate-rp/com.onestate.rp': 'OneState RP APK. Latest version 1.4.3 for Android. Download OneState RP APK from APKPure.',
  'onestaterp.example/download': 'Download OneState RP, available on Google Play and the App Store. Developer: OneState Labs Ltd.',
  'wabetainfo.com/whatsapp-rolls-out-new-features/': 'WhatsApp is rolling out sound stickers and a new chat theme feature this month for Android and iOS users.',
  'techcabal.com/2026/12/10/tech-news-today/': 'Technology news today: a major cloud outage hit African startups and a new fibre cable landed in Lagos this week.',
};
async function fakeFetch(url, opts = {}) {
  url = String(url);
  world.log.push(url);
  if (url.includes('generativelanguage')) return world.model(JSON.parse(opts.body));
  if (/bing\.com\/search/.test(url)) return world.searchDown ? R(503, 'down') : rss([...searchResults(url.split('q=')[1].split('&')[0]), ...(world.bingMany ? [1, 2, 3, 4, 5].map((i) => ({ t: `Extra result ${i}`, u: `https://blog.example.net/extra-${i}` })) : [])]);
  if (/duckduckgo/.test(url)) return R(202, '<html>anomaly: unusual traffic</html>', 'text/html');
  if (/news\.google\.com/.test(url)) return world.searchDown ? R(503, 'down') : rss(searchResults(url.split('q=')[1].split('&')[0]));
  if (/endoflife\.date\/api\/all\.json/.test(url)) return R(200, EOL.all);
  const eol = /endoflife\.date\/api\/(\w[\w-]*)\.json/.exec(url);
  if (eol) return EOL[eol[1]] ? R(200, EOL[eol[1]]) : R(404, {});
  if (/nodejs\.org\/dist\/index\.json/.test(url)) return R(200, [{ version: 'v25.2.0', date: '2026-11-12', lts: false }, { version: 'v24.11.0', date: '2026-10-28', lts: 'Krypton' }]);
  if (/er-api\.com/.test(url)) return R(500, {});
  const it = /itunes\.apple\.com\/search\?term=([^&]+)&entity=software&country=(\w+)/.exec(url);
  if (it) return world.itunesDown ? R(500, {}) : R(200, { resultCount: 1, results: /onestate/i.test(decodeURIComponent(it[1])) ? (world.itunes[it[2]] || []) : [] });
  if (/play\.google\.com\/store\/apps\/details\?id=com\.onestate\.rp/.test(url)) return world.playDown ? R(500, '') : new Response(world.playRaw !== undefined ? world.playRaw : playHtml(world.play.version), { status: 200, headers: { 'content-type': 'text/html' } });
  if (/play\.google\.com\/store\/search/.test(url)) return new Response('<a href="/store/apps/details?id=com.onestate.rp">x</a>', { status: 200, headers: { 'content-type': 'text/html' } });
  const key = url.replace(/^https?:\/\//, '').replace(/[?#].*$/, '');
  if (PAGES[key]) return page(PAGES[key]);
  throw new Error(`unexpected ${url}`);
}

// ---- the fake model: it answers ONLY from the evidence it is given
const planFor = (q, previous) => {
  if (/iphone 17|s26|camera/i.test(q) && (/iphone 17/i.test(q) || /iPhone 17 Pro Max/.test(previous))) return { subject: { type: 'device', name: 'iPhone 17 Pro Max vs Samsung Galaxy S26 Ultra', platforms: [] }, queries: [`iPhone 17 Pro Max vs Galaxy S26 Ultra ${/camera/i.test(q) ? 'camera ' : ''}comparison`, 'Samsung Galaxy S26 Ultra specifications review'], lookups: [] };
  if (/other platform|app store\?/i.test(q) && /store-google/.test(previous)) return { subject: { type: 'app', name: 'OneState RP', platforms: ['appstore'] }, queries: ['OneState RP App Store'], lookups: [] };
  if (/stable release|released|official source/i.test(q) && previous !== 'none') return { subject: { type: 'app', name: 'OneState RP', platforms: [] }, queries: [], lookups: [], reuse_previous: true };
  if (/compare/i.test(q)) return { subject: { type: 'app', name: 'OneState RP', platforms: ['play', 'appstore'] }, queries: ['OneState RP Google Play App Store version', 'OneState RP developer OneState Labs'], lookups: [] };
  if (/app store/i.test(q)) return { subject: { type: 'app', name: 'OneState RP', platforms: ['appstore'] }, queries: ['OneState RP App Store version'], lookups: [] };
  if (/play store/i.test(q)) return { subject: { type: 'app', name: 'OneState RP', platforms: ['play'] }, queries: ['OneState RP Google Play version', 'OneState RP release notes'], lookups: [] };
  if (/one ?ui|samsung/i.test(q)) return { subject: { type: 'device', name: 'One UI', platforms: [] }, queries: ['One UI newest stable rollout Samsung', 'site:samsung.com One UI stable update'], lookups: [] };
  return { subject: { type: 'other', name: null, platforms: [] }, queries: [q], lookups: [] };
};
function answerFrom(sys, question) {
  const ev = sys.slice(sys.indexOf('WEB RESULTS'));
  const num = (re) => { const m = new RegExp(`\\[(\\d+)\\] [^\\n]*${re}`, 'i').exec(ev); return m ? m[1] : null; };
  const has = (re) => new RegExp(re, 'i').test(ev);
  if (/official source/i.test(question)) {
    const nums = [...ev.matchAll(/\[(\d+)\] \(OFFICIAL (?:Google Play listing|Apple App Store listing|source)/g)].map((m) => m[1]);
    if (nums.length) return `The official sources are the store listings: ${nums.map((x) => `[${x}]`).join(' ')}.`;
  }
  const out = [];
  if (/iphone 17|s26|camera/i.test(question) && /200 MP/.test(ev)) out.push(`Camera: the Galaxy S26 Ultra has a 200 MP main sensor and four rear cameras including a 3x and a 5x telephoto; the iPhone 17 Pro Max has three 48 MP cameras [${num('camera comparison')}]. Overall the S26 Ultra has the stronger zoom range, the iPhone is more consistent for video.`);
  if (/play store|google play|both stores|compare|stable release|released|official source/i.test(question) || /OneState/.test(ev)) {
    const play = /Version shown on Google Play: ([\d.]+)/.exec(ev); const apple = /Current version on the App Store: ([\d.]+) \(released ([\d-]+)\)/.exec(ev);
    if (play) out.push(`Google Play (Android): ${play[1]} [${num('on Google Play')}], updated 2026-12-03.`);
    if (apple) out.push(`App Store (iOS): ${apple[1]}, released ${apple[2]} [${num('on the Apple App Store')}].`);
    if (/NOT FOUND|found NO app/.test(ev) && !apple && /app store/i.test(question)) out.push('Not on the App Store (checked).');
    if (has('THIRD-PARTY APK MIRROR') && /1\.4\.3/.test(ev)) out.push(`APKPure (third-party mirror, not an official store) lists an older 1.4.3 [${num('APKPure')}].`);
  }
  if (/one ?ui|samsung/i.test(question) && /One UI 9\.0/.test(ev)) out.push(`Newest stable: One UI 9.0 on Android 17, announced by Samsung on Oct 28, 2026 [${num('One UI 9\\.0 Update Notice')}]; SamMobile (third-party) confirms the stable rollout. The Wikipedia page still says One UI 7, which is outdated.`);
  if (/\bios\b/i.test(question) && /iOS 26\.2|version line 26: latest 26\.2/.test(ev)) out.push(`The newest stable iOS is 26.2, released 2026-12-01 [${num('releases \\(endoflife')}].`);
  if (/android version/i.test(question) && /Android 17/.test(ev)) out.push(`Android 17 is the current stable release (2026-06-10) [${num('(Android versions|android releases)')}].`);
  if (/node/i.test(question) && /v24\.11\.0/.test(ev)) out.push(`Node.js: newest LTS is v24.11.0 (2026-10-28); newest Current is v25.2.0 [${num('Node\\.js releases')}].`);
  if (/whatsapp/i.test(question) && /sound stickers/.test(ev)) out.push(`WhatsApp is rolling out sound stickers and a new chat theme feature [${num('WhatsApp rolls out')}].`);
  if (/news/i.test(question) && /cloud outage/.test(ev)) out.push(`A major cloud outage hit African startups and a new fibre cable landed in Lagos [${num('Tech news today')}].`);
  return out.length ? out.join('\n') : "I couldn't confirm that from these results.";
}
function model(body) {
  const sys = body.systemInstruction.parts[0].text;
  const user = body.contents[body.contents.length - 1].parts[0].text;
  world.modelCalls.push({ sys, user });
  const text = (() => {
    if (/RESEARCH PLANNER/.test(sys)) {
      if (world.badPlanner) return 'sorry, I cannot do JSON';
      const q = /CURRENT QUESTION: (.*)/.exec(user)[1];
      const prev = /PREVIOUS RESEARCH:\n([\s\S]*?)\n\nCURRENT/.exec(user)[1];
      if (world.plannerAssert) world.plannerAssert(user, prev);
      return JSON.stringify({ needs_research: true, clarify: null, official_urls: [], reuse_previous: false, ...planFor(q, prev) });
    }
    if (/You write web search queries/.test(sys)) return 'OneState RP latest version Google Play';
    if (/WEB RESULTS/.test(sys)) { const question = body.contents.filter((c) => c.role === 'user').pop().parts[0].text; return world.answer ? world.answer(sys, question) : answerFrom(sys, question); }
    return 'plain answer without research';
  })();
  return R(200, { candidates: [{ content: { parts: [{ text }] } }] });
}

async function withWorld(fn, tweak = () => {}) {
  store.setApiKey('gemini', KEY);
  Object.assign(world, { play: { version: '2.3.1' }, searchDown: false, itunesDown: false, playDown: false, badPlanner: false, plannerAssert: null, answer: null, modelCalls: [], log: [], model, playRaw: undefined, bingMany: false });
  world.itunes = { ng: [{ trackName: 'OneState RP', version: '2.1.0', currentVersionReleaseDate: '2026-12-02T10:00:00Z', sellerName: 'OneState Labs Ltd', bundleId: 'com.onestate.rp', trackViewUrl: 'https://apps.apple.com/ng/app/onestate-rp/id123456789?uo=4', minimumOsVersion: '16.0', formattedPrice: 'Free' }] };
  tweak();
  aisearch.clearCache(); aidata.clearCache(); aistores.clearCache(); chatbot.forget(OWNER);
  global.fetch = fakeFetch;
  try { await fn(); } finally { global.fetch = realFetch; store.setApiKey('gemini', ''); chatbot.forget(OWNER); }
}
const P = () => store.effectivePrefix();
async function ask(text) {
  sent.length = 0;
  await handler.handleMessage(sock, dm(OWNER, `${P()}ai ${text}`));
  await settle();
  const last = sent.filter((s) => s.c.text).pop();
  return last ? last.c.text : '';
}
const hit = (re) => world.log.filter((u) => re.test(u)).length;

test('1. latest iOS: the official release list and Apple\'s own page reach the model; the answer has the version, the date and sources', async () => {
  await withWorld(async () => {
    const out = await ask("what's the latest iOS version for iPhone");
    assert.match(out, /26\.2/); assert.match(out, /2026-12-01/); assert.match(out, /Sources:/);
    assert.ok(hit(/endoflife\.date\/api\/ios\.json/) >= 1 && hit(/support\.apple\.com/) >= 1 && hit(/bing\.com/) >= 1, 'release list, Apple page and a search were really requested');
    assert.match(world.modelCalls.pop().sys, /support\.apple\.com\/en-us\/100100/);
  });
});

test('2 and 3. Samsung: the newest STABLE One UI comes from Samsung\'s own notice, the stale Wikipedia page is recognised, Android and One UI are separate', async () => {
  for (const q of ["what's the latest stable One UI version", "what's the latest Samsung Android version"]) {
    await withWorld(async () => {
      const out = await ask(q);
      assert.match(out, /One UI 9\.0/); assert.match(out, /Android 17/); assert.match(out, /outdated/); assert.match(out, /Sources:[\s\S]*\[\d\] samsung\.com/, `${q}: Samsung's own notice is a source`);
      const sys = world.modelCalls.filter((c) => /WEB RESULTS/.test(c.sys)).pop().sys;
      assert.ok(sys.indexOf('One UI 9.0 Update Notice') < sys.indexOf('One UI - Wikipedia'), 'official before the reference page');
      assert.match(sys, /OFFICIAL source \(the maker\)/); assert.match(sys, /news site \(third party\)/); assert.match(sys, /reference data/);
      assert.ok(hit(/bing\.com\/search/) >= 2, 'several different searches');
    });
  }
});

test('4. latest Android', async () => {
  await withWorld(async () => {
    const out = await ask("what's the latest Android version");
    assert.match(out, /Android 17/); assert.match(out, /Sources:/); assert.ok(hit(/endoflife\.date\/api\/android\.json/) >= 1 && hit(/developer\.android\.com/) >= 1);
  });
});

test('5. OneState RP on the Play Store: the real listing is read; the APKPure 1.4.3 is labelled a third-party mirror and NOT given as the Play version', async () => {
  await withWorld(async () => {
    const out = await ask("what's the latest version of OneState RP on Play Store");
    assert.match(out, /Google Play \(Android\):\*? 2\.3\.1/); assert.match(out, /APKPure \(third-party mirror/); assert.ok(!/Play[^.\n]{0,40}1\.4\.3/.test(out.split('\n')[0]), 'the first line is the Play version');
    assert.strictEqual(hit(/itunes\.apple\.com/), 0, 'only the platform asked about is looked up');
    const sys = world.modelCalls.filter((c) => /WEB RESULTS/.test(c.sys)).pop().sys;
    assert.match(sys, /OFFICIAL Google Play listing/); assert.match(sys, /THIRD-PARTY APK MIRROR/); assert.match(sys, /Developer: OneState Labs Ltd/);
  });
});

test('6. OneState RP on the App Store: Apple\'s official API is asked in several countries, and the app is found where it exists', async () => {
  await withWorld(async () => {
    const out = await ask("what's the latest version of OneState RP on App Store");
    assert.match(out, /App Store \(iOS\):\*? 2\.1\.0, released 2026-12-02/); assert.ok(hit(/itunes\.apple\.com.*country=us/) >= 1 && hit(/itunes\.apple\.com.*country=ng/) >= 1);
    assert.strictEqual(hit(/play\.google\.com\/store\/apps\/details/), 0, 'Play is not looked up');
  });
});

test('7. compare both stores: two separate official checks, two different versions, the mirror labelled', async () => {
  await withWorld(async () => {
    const out = await ask("compare the latest OneState RP versions on both stores");
    assert.match(out, /Google Play \(Android\):\*? 2\.3\.1/); assert.match(out, /App Store \(iOS\):\*? 2\.1\.0/); assert.match(out, /third-party mirror/);
    assert.ok(hit(/itunes\.apple\.com/) >= 1 && hit(/play\.google\.com\/store\/apps\/details/) >= 1);
  });
});

test('8, 9 and 10. Node.js, WhatsApp features and today\'s tech news', async () => {
  await withWorld(async () => {
    const node = await ask("what's the latest Node.js version");
    assert.match(node, /v24\.11\.0/); assert.match(node, /v25\.2\.0/); assert.ok(hit(/nodejs\.org\/dist\/index\.json/) >= 1);
    const wa = await ask('what are the latest WhatsApp features');
    assert.match(wa, /sound stickers/); assert.match(wa, /Sources:/);
    const news = await ask("what are today's major technology news");
    assert.match(news, /cloud outage/); assert.match(news, /Sources:/); assert.ok(hit(/news\.google\.com/) >= 1, 'news feeds are used for news');
  });
});

test('follow-ups: "what about the App Store?", "is that the stable release?", "when was it released?", "give me the official source"', async () => {
  await withWorld(async () => {
    world.plannerAssert = (user, prev) => { if (/CURRENT QUESTION: What about/.test(user)) assert.match(prev, /OneState RP/, 'the planner is told what was researched before'); };
    const first = await ask("what's the latest version of OneState RP on Play Store");
    assert.match(first, /2\.3\.1/);
    const second = await ask('What about the App Store?');
    assert.match(second, /App Store \(iOS\):\*? 2\.1\.0/, 'the other platform, for the same app');
    const stable = await ask('Is that the stable release?');
    assert.match(world.modelCalls.filter((c) => /WEB RESULTS/.test(c.sys)).pop().sys, /\(from the earlier answer;/, 'the earlier sources are part of the evidence');
    assert.ok(stable.length > 0);
    const when = await ask('When was it released?');
    assert.match(world.modelCalls.filter((c) => /WEB RESULTS/.test(c.sys)).pop().sys, /dated 2026-12-0[23]/, 'the dates of the earlier sources are known');
    assert.ok(when.length > 0);
    const src = await ask('Give me the official source');
    assert.match(src, /Sources:\n\[\d\] (play\.google\.com|apps\.apple\.com)/, 'the official store pages are the sources');
  });
});

test('a store check that really finds nothing says so; one that FAILED technically is said to be unverified, never "missing"', async () => {
  await withWorld(async () => {
    world.itunes = {};
    await ask("what's the latest version of OneState RP on App Store");
    const sys1 = world.modelCalls.filter((c) => /WEB RESULTS/.test(c.sys)).pop().sys;
    assert.match(sys1, /found NO app with a matching name/);
  });
  await withWorld(async () => {
    world.itunesDown = true;
    await ask("what's the latest version of OneState RP on App Store");
    const sys2 = world.modelCalls.filter((c) => /WEB RESULTS/.test(c.sys)).pop().sys;
    assert.match(sys2, /FAILED technically/); assert.ok(!/found NO app/.test(sys2));
  });
});

test('Play shows no single version ("Varies with device"): that is reported, and the APKPure number is NOT used to fill the gap', async () => {
  await withWorld(async () => {
    world.play = { version: null };
    await ask("what's the latest version of OneState RP on Play Store");
    const sys = world.modelCalls.filter((c) => /WEB RESULTS/.test(c.sys)).pop().sys;
    assert.match(sys, /Version shown on Google Play: NONE/); assert.match(sys, /THIRD-PARTY APK MIRROR/);
    assert.ok(!/Version shown on Google Play: 1\.4\.3/.test(sys));
  });
});

test('one store has the app, the other search found nothing: the other store is asked again under the name the first one uses', async () => {
  await withWorld(async () => {
    world.itunes = { ng: [{ trackName: 'OneState RP', version: '2.1.0', currentVersionReleaseDate: '2026-12-02T10:00:00Z', sellerName: 'OneState Labs Ltd', bundleId: 'com.onestate.rp', trackViewUrl: 'https://apps.apple.com/ng/app/onestate-rp/id1', minimumOsVersion: '16.0' }] };
    const origSearch = world.log; // the Play search page and web search find nothing the first time
    const before = hit(/play\.google\.com\/store\/apps\/details/);
    assert.strictEqual(before, 0);
    await ask('compare the latest OneState RP versions on both stores');
    assert.ok(hit(/play\.google\.com\/store\/apps\/details\?id=com\.onestate\.rp/) >= 1 && origSearch === world.log);
  });
});

test('every search engine and store down: the model is not asked, and the answer says exactly that nothing could be checked', async () => {
  await withWorld(async () => {
    world.searchDown = true; world.itunesDown = true; world.playDown = true;
    const out = await ask("what's the latest version of OneState RP on Play Store");
    assert.match(out, /could not check this: live web search is not responding/); assert.ok(!/2\.3\.1|1\.4\.3/.test(out));
    assert.strictEqual(world.modelCalls.filter((c) => /WEB RESULTS/.test(c.sys)).length, 0, 'no guessing');
  });
});

test('a planner that answers rubbish does not stop the research: a plain plan takes over and the answer is still found', async () => {
  await withWorld(async () => {
    world.badPlanner = true;
    const out = await ask("what's the latest version of OneState RP on Play Store");
    assert.match(out, /2\.3\.1/);
    assert.strictEqual(aisearch.diag[aisearch.diag.length - 1].plan.from, 'fallback');
  });
});

test('an answer that says "could not confirm" triggers a DIFFERENT second round (a new plan), then a new answer', async () => {
  await withWorld(async () => {
    let calls = 0;
    world.answer = (sys, q) => (++calls === 1 ? "I couldn't confirm that from these results." : answerFrom(sys, q));
    const out = await ask("what's the latest version of OneState RP on Play Store");
    assert.match(out, /2\.3\.1/);
    const planners = world.modelCalls.filter((c) => /RESEARCH PLANNER/.test(c.sys));
    assert.ok(planners.length >= 2 && /ROUND 2/.test(planners[planners.length - 1].user), 'a second planning round happened');
    assert.ok(aisearch.diag[aisearch.diag.length - 1].retried);
  });
});

test('diagnostics: every research question records the plan, each search service, each lookup, the counts and whether the evidence was used', async () => {
  await withWorld(async () => {
    aisearch.diag.length = 0;
    await ask('compare the latest OneState RP versions on both stores');
    const d = aisearch.diag[aisearch.diag.length - 1];
    assert.ok(d.plan.queries.length >= 1 && d.plan.platforms.length === 2); assert.ok(d.feeds.some((f) => f.feed === 'bing' && f.status === 200));
    assert.ok(d.feeds.some((f) => f.feed === 'duckduckgo' && f.blocked), 'a blocked search engine is reported as blocked');
    assert.ok(d.adapters.some((a) => /^appstore/.test(a.adapter)) && d.adapters.some((a) => /^play/.test(a.adapter)));
    assert.ok(d.results >= 1 && d.pagesRead >= 1); assert.strictEqual(d.cited, true); assert.ok(!JSON.stringify(d).includes('AIza'));
  });
});

test('conversations stay separate: research state of one chat is never given to another', async () => {
  await withWorld(async () => {
    const seen = [];
    world.plannerAssert = (user, prev) => seen.push(prev);
    await ask("what's the latest version of OneState RP on Play Store");
    sent.length = 0;
    await handler.handleMessage(sock, dm('27811111111@s.whatsapp.net', `${P()}ai what about the other platform?`));
    await settle();
    assert.ok(seen.every((p, i) => i === 0 || !/OneState/.test(p)) , 'another chat has no research state');
    chatbot.forget('27811111111@s.whatsapp.net');
  });
});

test('the parser for Google Play listings: reads the app, ignores moved slots by matching the package name, and survives broken pages', () => {
  const html = playHtml('9.9.9');
  const r = aistores.parsePlay(html, 'com.onestate.rp');
  assert.strictEqual(r.title, 'OneState RP'); assert.strictEqual(r.version, '9.9.9'); assert.strictEqual(r.developer, 'OneState Labs Ltd'); assert.strictEqual(r.updatedTs, ts);
  assert.strictEqual(aistores.parsePlay(playHtml(null), 'com.onestate.rp').version, null);
  assert.strictEqual(aistores.parsePlay('<html>nothing here</html>', 'x.y'), null);
  assert.strictEqual(aistores.parsePlay('AF_initDataCallback({key: \'ds:5\', hash: \'1\', data:[[[broken, sideChannel: {}});', 'x.y'), null);
});


// ======================= v2.5.9: reliability, grounding, unreadable pages, planner guard, busy AI service
test('every AI service rate limited: the official facts are shown directly (with sources) instead of an error', async () => {
  await withWorld(async () => {
    world.model = () => R(429, { error: { message: 'Rate limit reached' } });
    const out = await ask('compare the latest OneState RP versions on both stores');
    assert.match(out, /Version shown on Google Play: 2\.3\.1/); assert.match(out, /Current version on the App Store: 2\.1\.0/);
    assert.match(out, /straight from the official lookups/); assert.match(out, /Sources:/);
  });
});

test('the grounding check: a version the evidence does not contain is caught, the answer is written again, and what is still unsupported is cut', async () => {
  await withWorld(async () => {
    let calls = 0;
    world.answer = (sys, q) => (/CORRECTION/.test(sys) ? 'Newest stable: One UI 9.0 on Android 17 [1].' : (calls++, 'One UI 9.0 is built on Android 15 [1].'));
    const out = await ask("what's the latest stable One UI version");
    assert.ok(!/Android 15/.test(out), out); assert.match(out, /Android 17/); assert.strictEqual(calls, 1);
  });
  await withWorld(async () => {
    world.answer = () => 'One UI 9.0 is the newest [1].\nIt is built on Android 15 and 9.9.9 [1].';
    const out = await ask("what's the latest stable One UI version");
    assert.ok(!/Android 15|9\.9\.9/.test(out), out); assert.match(out, /One UI 9\.0 is the newest/);
  });
});

test('a "Sources" list written by the model is replaced by the real one (never two)', async () => {
  await withWorld(async () => {
    world.answer = (sys, q) => `${answerFrom(sys, q)}\n\nSources:\n[1] made up - https://nope.example`;
    const out = await ask("what's the latest iOS version for iPhone");
    assert.strictEqual((out.match(/Sources:/g) || []).length, 1); assert.ok(!/made up|nope\.example/.test(out));
  });
});

test('a Play listing that opens but cannot be read is "unreadable" (unverified), NEVER "not on Google Play"', async () => {
  await withWorld(async () => {
    world.playRaw = '<html><body>consent page, no app data here</body></html>';
    await ask("what's the latest version of OneState RP on Play Store");
    const sys = world.modelCalls.filter((c) => /WEB RESULTS/.test(c.sys)).pop().sys;
    assert.match(sys, /could NOT be read/); assert.match(sys, /NOT evidence that the app is missing/); assert.ok(!/found NO listing/.test(sys));
  });
  await withWorld(async () => {
    world.playRaw = '<html><head><title>OneState RP - Apps on Google Play</title></head><body>layout changed</body></html>';
    await ask("what's the latest version of OneState RP on Play Store");
    const sys = world.modelCalls.filter((c) => /WEB RESULTS/.test(c.sys)).pop().sys;
    assert.match(sys, /OneState RP on Google Play/); assert.match(sys, /Version shown on Google Play: NOT READABLE/);
  });
});

test('the planner cannot send operating-system questions to the app stores or GitHub', async () => {
  await withWorld(async () => {
    const real = world.model;
    world.model = (body) => (/RESEARCH PLANNER/.test(body.systemInstruction.parts[0].text)
      ? R(200, { candidates: [{ content: { parts: [{ text: JSON.stringify({ needs_research: true, subject: { type: 'app', name: 'Samsung Android', platforms: ['play', 'appstore'] }, queries: ['Samsung Android latest stable'], lookups: [{ tool: 'play', term: 'Samsung Android' }, { tool: 'appstore', term: 'Samsung Android' }, { tool: 'github', term: 'samsung/android' }] }) }] } }] })
      : real(body));
    await ask("what's the latest Samsung Android version");
    assert.strictEqual(hit(/itunes\.apple\.com/), 0); assert.strictEqual(hit(/play\.google\.com\/store/), 0); assert.strictEqual(hit(/api\.github\.com/), 0);
  });
});

test('Bing answers well: DuckDuckGo is not asked at all (it blocks servers and costs time); with few results it is', async () => {
  await withWorld(async () => {
    world.bingMany = true;
    await ask("what's the latest version of OneState RP on Play Store");
    assert.strictEqual(hit(/duckduckgo/), 0, 'enough from Bing');
  });
  await withWorld(async () => {
    await ask("what's the latest version of OneState RP on Play Store");
    assert.ok(hit(/duckduckgo/) >= 1, 'a thin answer from Bing gets company');
  });
});

test('the evidence given to the model is kept short (free AI services limit the tokens per minute)', () => {
  const items = Array.from({ length: 12 }, (_, i) => ({ title: `Item ${i}`, url: `https://example.org/${i}`, kind: 'news', excerpt: 'x'.repeat(2000) }));
  const block = aisearch.blockOf(items);
  assert.ok(block.length < 7600, `block ${block.length}`); assert.ok(block.startsWith('[1]')); assert.ok(!block.includes('x'.repeat(900)), 'long pages are cut');
});

test('real-time data: weather (Open-Meteo) and crypto prices (CoinGecko) are fetched live and labelled with their time', async () => {
  const seen = [];
  global.fetch = async (url) => {
    url = String(url); seen.push(url);
    if (/geocoding-api\.open-meteo\.com/.test(url)) return R(200, { results: [{ name: 'Lagos', country: 'Nigeria', admin1: 'Lagos', latitude: 6.45, longitude: 3.39 }] });
    if (/api\.open-meteo\.com\/v1\/forecast/.test(url)) return R(200, { current: { time: '2026-12-12T09:00', temperature_2m: 29.4, apparent_temperature: 33, relative_humidity_2m: 78, weather_code: 2, wind_speed_10m: 11, precipitation: 0 }, daily: { time: ['2026-12-12', '2026-12-13'], weather_code: [2, 61], temperature_2m_min: [24, 24], temperature_2m_max: [31, 30], precipitation_probability_max: [20, 70] } });
    if (/api\.coingecko\.com/.test(url)) return R(200, { bitcoin: { usd: 98765.4, ngn: 160000000, usd_24h_change: 1.234, last_updated_at: 1796900000 } });
    throw new Error(`unexpected ${url}`);
  };
  try {
    aidata.clearCache();
    const w = await aidata.weather('what is the weather in Lagos today', { adapters: [] });
    assert.match(w[0].excerpt, /LIVE weather for Lagos/); assert.match(w[0].excerpt, /29\.4 °C/); assert.match(w[0].excerpt, /rain chance 70%/);
    const c = await aidata.crypto('what is the bitcoin price now', { adapters: [] });
    assert.match(c[0].excerpt, /bitcoin: 98,765\.4 USD/); assert.match(c[0].excerpt, /24h change 1\.23%/);
    assert.deepStrictEqual(await aidata.weather('how are you', { adapters: [] }), [], 'no weather intent: nothing fetched');
    assert.strictEqual(aidata.placeOf('weather in Port Harcourt today'), 'Port Harcourt');
    const all = await aidata.collect('bitcoin price and the weather in Lagos', { adapters: [] });
    assert.ok(all.some((x) => x.source === 'CoinGecko') && all.some((x) => x.source === 'Open-Meteo'));
  } finally { global.fetch = realFetch; aidata.clearCache(); }
});

test('the official release pages for iOS and Android are known; software that is not Apple or Google gets none', () => {
  assert.deepStrictEqual(aidata.officialPages('latest iOS for iPhone'), ['https://support.apple.com/en-us/100100']);
  assert.deepStrictEqual(aidata.officialPages('latest android version'), ['https://developer.android.com/about/versions']);
  assert.deepStrictEqual(aidata.officialPages('latest samsung android'), []); assert.deepStrictEqual(aidata.officialPages('latest node version'), []);
});


test('a phone comparison is researched (specs from a comparison page), and "What about the camera?" keeps the same two phones without asking', async () => {
  await withWorld(async () => {
    world.plannerAssert = (user, prev) => { if (/CURRENT QUESTION: What about the camera/.test(user)) assert.match(prev, /iPhone 17 Pro Max/, 'the planner is told which phones were discussed'); };
    const first = await ask('Which phone is better, iPhone 17 Pro Max or Samsung S26 Ultra?');
    assert.ok(hit(/gsmarena\.com/) >= 1, 'the comparison page was really read'); assert.match(first, /Camera|camera/);
    const second = await ask('What about the camera?');
    assert.match(second, /200 MP/); assert.ok(!/which (two )?(phones|models|devices)/i.test(second), 'it does not ask which phones');
    const d = aisearch.diag[aisearch.diag.length - 1];
    assert.ok(d.plan.queries.some((x) => /camera/i.test(x)), 'the camera is in the searches'); assert.ok(world.modelCalls.some((c) => /RESEARCH PLANNER/.test(c.sys) && /iPhone 17 Pro Max/.test(c.user)));
  });
});
