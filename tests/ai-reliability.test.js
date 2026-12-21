// v2.5.9: the AI keeps working when its services are limited or down, and basic things never need a model at all.
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const store = require('../whatsapp/store');
const ai = require('../core/ai');
const instant = require('../core/aiinstant');
const verify = require('../core/aiverify');

const realFetch = global.fetch;
const R = (status, body, headers = {}) => ({ ok: status < 400, status, headers: { get: (k) => headers[k.toLowerCase()] || null }, text: async () => JSON.stringify(body) });
const groqOk = (t) => R(200, { choices: [{ message: { content: t } }] });
const setKeys = (k) => { for (const n of ['gemini', 'groq', 'pollinations']) store.setApiKey(n, k[n] || ''); };
Object.assign(ai.timing, { hedge: 3000, giveUp: 8000 });
const ask = (text, o = {}) => ai.chat([{ role: 'user', content: text }], { smart: true, ...o });

test('a short rate limit is waited out and the SAME model answers (no fallback to a weaker one)', async () => {
  setKeys({ groq: 'gsk_test_key_0000000000' });
  const asked = [];
  global.fetch = async (url, o) => {
    const b = JSON.parse(o.body); asked.push(b.model);
    if (asked.length === 1) return R(429, { error: { message: 'Rate limit reached. Please try again in 0.3s.' } });
    return groqOk('Volcanoes are openings in the crust.');
  };
  try {
    const out = await ask('tell me about volcanoes');
    assert.match(out, /Volcanoes/); assert.strictEqual(asked.length, 2); assert.strictEqual(asked[0], asked[1], 'the same model, after waiting');
  } finally { global.fetch = realFetch; setKeys({}); }
});

test('a model that does not exist for this key is remembered and not asked again', async () => {
  setKeys({ groq: 'gsk_test_key_0000000000' });
  const asked = []; let ghost = null;
  global.fetch = async (url, o) => {
    const b = JSON.parse(o.body); asked.push(b.model);
    if (!ghost) ghost = b.model;
    return b.model === ghost ? R(404, { error: { message: `The model \`${ghost}\` does not exist or you do not have access to it.` } }) : groqOk('A fine answer about rivers.');
  };
  try {
    assert.match(await ask('tell me about rivers'), /rivers/);
    const before = asked.filter((m) => m === ghost).length;
    assert.match(await ask('tell me about lakes'), /rivers/);
    assert.strictEqual(asked.filter((m) => m === ghost).length, before, 'not asked again');
  } finally { global.fetch = realFetch; setKeys({}); }
});

test('the clock and plain arithmetic are answered locally: no model, no network, no rate limit', async () => {
  setKeys({ groq: 'gsk_test_key_0000000000' });
  let calls = 0; global.fetch = async () => { calls++; throw new Error('no network expected'); };
  try {
    assert.match(await ask('what time is it?'), /^It is \d\d:\d\d on \w+day, \d+ \w+ \d{4} \(/);
    assert.match(await ask("what's the date today"), /^Today is \w+day, \d+ \w+ \d{4}\.$/);
    assert.match(await ask('what year is it'), /^It is \d{4}\.$/);
    assert.strictEqual(await ask('15% of 8400'), '15% of 8400 = 1,260');
    assert.strictEqual(await ask('calculate 12*(3+4)'), '12*(3+4) = 84');
    assert.strictEqual(calls, 0);
  } finally { global.fetch = realFetch; setKeys({}); }
  assert.strictEqual(instant.answer('if I pay 15% of 8400 as tax, what remains for me afterwards?'), null, 'a word problem goes to the model');
  assert.strictEqual(instant.answer('what is the capital of Kenya'), null);
});

test('when every AI service is down, a greeting or a thank-you still gets a friendly reply; a real question still reports the failure', async () => {
  setKeys({ groq: 'gsk_test_key_0000000000' });
  global.fetch = async () => R(500, { error: { message: 'down' } });
  try {
    assert.strictEqual(await ask('hello'), 'Hello! How can I help you?');
    assert.strictEqual(await ask('thanks'), 'You are welcome!');
    await assert.rejects(ask('tell me about volcanoes'));
  } finally { global.fetch = realFetch; setKeys({}); }
});

test('the answer check: dotted versions need to be in the evidence, single numbers need their product name next to them', () => {
  const ev = 'nodejs releases: version line 24: latest 24.11.0. iOS 27.1 is out. One UI 9.0 is based on Android 17.';
  assert.deepStrictEqual(verify.unsupported('Node.js 24.11.0, iOS 27.1, One UI 9 on Android 17 [1].', ev, 'x'), []);
  assert.deepStrictEqual(verify.unsupported('One UI 9 uses Android 15 and 9.1.2', ev, ''), ['Android 15', '9.1.2']);
  assert.deepStrictEqual(verify.unsupported('You asked about iOS 30', ev, 'what about iOS 30'), [], 'something the user said is not an invention');
  assert.strictEqual(verify.strip('Good line.\nBad Android 15 line.', ['Android 15']), 'Good line.');
});
