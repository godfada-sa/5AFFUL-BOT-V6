'use strict';
// Groq first, Gemini when Groq is used up (and the other way round), for text, pictures and voice notes. The internet is simulated.
const { test, afterEach } = require('node:test');
const assert = require('node:assert');
const os = require('os'); const fs = require('fs'); const path = require('path');
process.env.SAFFUL_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'groqfirst-'));
const store = require('../whatsapp/store');
const ai = require('../core/ai');

const R = (status, body, headers = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
const groq = (t) => R(200, { choices: [{ message: { content: t } }] });
const gem = (t) => R(200, { candidates: [{ content: { parts: [{ text: t }] } }] });
const used = () => R(429, { error: { message: 'Rate limit reached. Please try again in 45m10s' } });
const keys = (g, q) => { store.setApiKey('gemini', g ? 'AIza-test-key-0000000000' : null); store.setApiKey('groq', q ? 'gsk_test_key_0000000000' : null); };
const realFetch = global.fetch;
async function net(h, fn) {
  const log = [];
  global.fetch = async (u, o) => {
    const url = String(u); const who = url.includes('groq.com') ? 'groq' : url.includes('generativelanguage') ? 'gemini' : 'free';
    log.push(who);
    return h[who] ? h[who](url, o) : R(503, 'down');
  };
  try { return await fn(log); } finally { global.fetch = realFetch; }
}
const hi = [{ role: 'user', content: 'tell me something' }];
afterEach(() => { ai._test.cool.clear(); ai._test.dead.clear(); keys(false, false); });

test('Groq answers first when both keys are there', async () => {
  keys(true, true);
  await net({ groq: () => groq('from groq'), gemini: () => gem('from gemini') }, async (log) => {
    assert.strictEqual(await ai.chat(hi), 'from groq'); assert.deepStrictEqual(log, ['groq']);
  });
});

test('Groq used up: Gemini answers, and Groq is not asked again until it is free', async () => {
  keys(true, true);
  await net({ groq: used, gemini: () => gem('from gemini') }, async (log) => {
    assert.strictEqual(await ai.chat(hi), 'from gemini');
    log.length = 0;
    assert.strictEqual(await ai.chat(hi), 'from gemini'); assert.deepStrictEqual(log, ['gemini']);
  });
});

test('Gemini used up: a long text goes to Groq without knocking on Gemini again', async () => {
  keys(true, true);
  const long = 'word '.repeat(5000);
  await net({ groq: () => groq('from groq'), gemini: used }, async (log) => {
    assert.strictEqual(await ai.work('s', long), 'from groq'); assert.strictEqual(log[0], 'gemini', 'a long text starts with Gemini');
    assert.strictEqual(ai.ready('gemini'), false);
    log.length = 0;
    assert.strictEqual(await ai.work('s', long), 'from groq'); assert.deepStrictEqual(log, ['groq']);
  });
});

test('a short rate limit is not waited out while the other service can answer', async () => {
  keys(true, true);
  await net({ groq: () => R(429, { error: { message: 'try again in 9s' } }), gemini: () => gem('quick') }, async () => {
    const t = Date.now(); assert.strictEqual(await ai.chat(hi), 'quick'); assert.ok(Date.now() - t < 3000);
  });
});

test('both used up: they are asked once more, and the error says why', async () => {
  keys(true, true);
  await net({ groq: used, gemini: used }, async (log) => {
    await assert.rejects(ai.chat(hi), /Groq.*Gemini/s);
    log.length = 0; await assert.rejects(ai.chat(hi)); assert.ok(log.includes('groq') && log.includes('gemini'));
  });
});

test('a new key starts fresh', async () => {
  keys(true, true);
  await net({ groq: used, gemini: () => gem('g') }, async () => { await ai.chat(hi); });
  assert.strictEqual(ai.ready('groq'), false);
  store.setApiKey('groq', 'gsk_another_key_1111111'); assert.strictEqual(ai.ready('groq'), true);
});

test('pictures: Groq with a model that exists, then Gemini', async () => {
  keys(true, true);
  let model;
  await net({ groq: (u, o) => { model = JSON.parse(o.body).model; return groq('a cat'); } }, async (log) => {
    assert.strictEqual(await ai.see(Buffer.from('x'), 'image/jpeg', 'what?'), 'a cat'); assert.deepStrictEqual(log, ['groq']); assert.ok(!/llama-4/.test(model));
  });
  await net({ groq: used, gemini: () => gem('a dog') }, async () => assert.strictEqual(await ai.see(Buffer.from('x'), 'image/jpeg', 'what?'), 'a dog'));
});

test('voice notes: Groq, its second model, then Gemini; silence is not an error', async () => {
  keys(true, true);
  await net({ groq: () => R(200, { text: 'remind me' }) }, async (log) => { assert.strictEqual(await ai.listen(Buffer.from('x')), 'remind me'); assert.deepStrictEqual(log, ['groq']); });
  await net({ groq: () => R(200, { text: '' }) }, async (log) => { assert.strictEqual(await ai.listen(Buffer.from('x')), ''); assert.strictEqual(log.length, 1); });
  await net({ groq: used, gemini: () => gem('hello') }, async (log) => {
    assert.strictEqual(await ai.listen(Buffer.from('x')), 'hello'); assert.deepStrictEqual(log, ['groq', 'groq', 'gemini']);
    log.length = 0; await ai.listen(Buffer.from('x')); assert.deepStrictEqual(log, ['gemini']);
  });
});

test('only one key: everything still works', async () => {
  keys(false, true);
  await net({ groq: (u) => (u.includes('audio') ? R(200, { text: 'v' }) : groq('t')) }, async () => { assert.strictEqual(await ai.chat(hi), 't'); assert.strictEqual(await ai.listen(Buffer.from('x')), 'v'); });
  keys(true, false);
  await net({ gemini: () => gem('t') }, async () => { assert.strictEqual(await ai.chat(hi), 't'); assert.strictEqual(await ai.see(Buffer.from('x'), 'image/png', 'q'), 't'); });
  keys(false, false);
  await assert.rejects(ai.listen(Buffer.from('x')), (e) => e.noKey === true);
});

test('dashboard: the Groq key is checked, saved and never given back', async () => {
  const { HANDLERS } = require('../core/dashsettings');
  const told = []; const env = { no: (m) => new Error(m), tell: async (t) => told.push(t) };
  await net({ groq: (u, o) => R(/Good/.test(o.headers.Authorization) ? 200 : 401, {}) }, async () => {
    await assert.rejects(HANDLERS['bot.set']({ set: { groqKey: 'gsk_WrongKey1234567890' } }, env), /not valid/);
    assert.ok(!store.getApiKey('groq'));
    const out = JSON.stringify(await HANDLERS['bot.set']({ set: { groqKey: 'gsk_GoodKey1234567890' } }, env));
    assert.strictEqual(store.getApiKey('groq'), 'gsk_GoodKey1234567890'); assert.ok(!(out + told).includes('GoodKey')); assert.match(told[0], /Groq API key/);
  });
});

test('a long file when Gemini runs out in the middle: asked again, short enough for Groq', async () => {
  keys(true, true);
  const file = await require('../core/askfile').load(Buffer.from('The rent is 500 cedis. '.repeat(3000)), 'a.txt');
  await net({ groq: (u, o) => (o.body.length > 24000 ? R(413, { error: { message: 'Request too large' } }) : groq('500 cedis')), gemini: used }, async () => {
    assert.strictEqual(await require('../core/askfile').ask(file, 'how much is the rent?'), '500 cedis');
  });
});
