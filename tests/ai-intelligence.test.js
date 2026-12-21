// v2.6.0: model router, reasoning levels, continuation, code execution, memory, long-conversation summaries, benchmark and audit tools.
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const store = require('../whatsapp/store');
const ai = require('../core/ai');
const chatbot = require('../whatsapp/chatbot');
const aimemory = require('../core/aimemory');
const bench = require('../tools/ai-benchmark');
const audit = require('../tools/ai-audit');

const realFetch = global.fetch;
console.log = () => {};
Object.assign(ai.timing, { hedge: 3000, giveUp: 8000 });
const R = (status, body, headers = {}) => ({ ok: status < 400, status, headers: { get: (k) => headers[k.toLowerCase()] || null }, text: async () => JSON.stringify(body) });
const gem = (t, finish) => R(200, { candidates: [{ content: { parts: [{ text: t }] }, ...(finish ? { finishReason: finish } : {}) }] });
const setKeys = (k) => { for (const n of ['gemini', 'groq', 'pollinations']) store.setApiKey(n, k[n] || ''); };
const KEY = { gemini: 'AIza-test-key-0000000000' };
const sys = (b) => b.systemInstruction.parts[0].text;
const modelOf = (url) => /models\/([^:]+):/.exec(url)[1];
const ask = (q, o = {}) => ai.chat([{ role: 'user', content: q }], { smart: true, ...o });

test('the lineup has no retired models, and levels are told apart: small talk, ordinary question, real analysis', () => {
  const all = [...ai._test.MODELS.groq(), ...ai._test.MODELS.gemini()].join(' ');
  assert.ok(!/llama-3\.3-70b|llama-3\.1-8b/.test(all), 'Groq retired these on 2026-08-16');
  for (const [q, lvl] of [['hi', 'quick'], ['thanks bro', 'quick'], ['how far', 'quick'], ['tell me about volcanoes', 'think'], ['what is the capital of Kenya?', 'think'], ['Which phone is better, iPhone 17 Pro Max or Samsung S26 Ultra?', 'deep'], ['my wifi is not working, how do I fix it', 'deep'], ['if I invest 5000 at 7% for 10 years what do I get', 'deep'], ['how far is Lagos from Abuja', 'deep']]) assert.strictEqual(ai.classify(q), lvl, q);
});

test('the router: small talk goes to the small models, real questions to the strongest; nothing sticks to a weaker model', () => {
  const o = ai._test.orderModels;
  assert.match(o('gemini', 'chat')[0], /lite/); assert.ok(!/lite/.test(o('gemini', 'think')[0])); assert.strictEqual(o('gemini', 'think')[0], 'gemini-flash-latest'); assert.strictEqual(o('groq', 'think')[0], 'openai/gpt-oss-120b'); assert.match(o('groq', 'light')[0], /20b/);
  ai._test.cool.set('groq|openai/gpt-oss-120b', Date.now() + 60000);
  assert.notStrictEqual(o('groq', 'think')[0], 'openai/gpt-oss-120b', 'a model with no quota left is put aside');
  ai._test.cool.delete('groq|openai/gpt-oss-120b');
  assert.strictEqual(o('groq', 'think')[0], 'openai/gpt-oss-120b', 'and the strong one is first again as soon as it is free (the weaker one that stood in does not stay in charge)');
});

test('a used-up daily quota (retry hint in the body) puts the model aside: it is not asked again with every message', async () => {
  setKeys(KEY);
  const asked = [];
  global.fetch = async (url, o) => {
    const m = modelOf(url); asked.push(m);
    if (m === 'gemini-flash-latest') return R(429, { error: { message: 'Quota exceeded for metric generate_content_free_tier_requests, limit: 20', details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '70236s' }] } });
    return gem('A good answer about volcanoes.');
  };
  try {
    assert.match(await ask('tell me about volcanoes'), /volcanoes/);
    const first = asked.filter((m) => m === 'gemini-flash-latest').length;
    assert.strictEqual(first, 1);
    assert.match(await ask('tell me about rivers'), /volcanoes/);
    assert.strictEqual(asked.filter((m) => m === 'gemini-flash-latest').length, 1, 'not asked again');
  } finally { global.fetch = realFetch; setKeys({}); ai._test.cool.clear(); }
});

test('reasoning levels reach the model: small talk thinks little, an ordinary question some, an analysis a lot (and gets room to answer)', async () => {
  setKeys(KEY);
  const bodies = {};
  global.fetch = async (url, o) => { const b = JSON.parse(o.body); bodies[b.contents[0].parts[0].text.slice(0, 12)] = b.generationConfig; return gem('fine'); };
  try {
    await ask('hello there'); await ask('tell me about volcanoes'); await ask('why does my router keep disconnecting, how do I fix it');
    const quick = bodies['hello there']; const think = bodies['tell me abou']; const deep = bodies['why does my '];
    assert.ok(deep.maxOutputTokens >= 8000 && think.maxOutputTokens >= 3500 && quick.maxOutputTokens <= 1500);
    assert.strictEqual(deep.thinkingConfig.thinkingLevel, 'medium'); assert.strictEqual(think.thinkingConfig.thinkingLevel, 'low');
  } finally { global.fetch = realFetch; setKeys({}); ai._test.cool.clear(); }
});

test('an answer cut off by the length limit is continued, not left in the middle of a sentence', async () => {
  setKeys(KEY);
  let n = 0; const sent = [];
  global.fetch = async (url, o) => { const b = JSON.parse(o.body); sent.push(b.contents.map((c) => c.parts[0].text).join('|')); return ++n === 1 ? gem('First part of the explanation, which stops in the mid', 'MAX_TOKENS') : gem('dle of a sentence and is now finished.', 'STOP'); };
  try {
    const out = await ask('explain how vaccines work');
    assert.match(out, /stops in the mid dle|stops in the middle of a sentence|mid\s?dle of a sentence and is now finished/); assert.strictEqual(n, 2);
    assert.match(sent[1], /Continue exactly where you stopped/);
  } finally { global.fetch = realFetch; setKeys({}); ai._test.cool.clear(); }
});

test('calculation questions let Gemini run code; a model that refuses the tool is asked again without it', async () => {
  setKeys(KEY);
  const bodies = [];
  global.fetch = async (url, o) => { const b = JSON.parse(o.body); bodies.push(b); return b.tools ? R(400, { error: { message: 'tool use is not supported for this model' } }) : gem('You will have about 9,835.76.'); };
  try {
    const out = await ask('if I invest 5000 at 7% compound interest for 10 years, what will I have?');
    assert.match(out, /9,835/); assert.ok(bodies[0].tools && bodies[0].tools[0].code_execution, 'code execution was offered'); assert.ok(!bodies[bodies.length - 1].tools, 'and dropped when refused');
    bodies.length = 0;
    await ask('tell me about volcanoes'); assert.ok(!bodies[0].tools, 'no code tool for ordinary questions');
  } finally { global.fetch = realFetch; setKeys({}); ai._test.cool.clear(); }
});

const DM1 = '2348011111111@s.whatsapp.net'; const DM2 = '2348022222222@s.whatsapp.net'; const GROUP = '120363000000000000@g.us';
test('memory: only what is asked, private chats only, secrets refused, one person never sees another\'s, and the AI really receives it', async () => {
  aimemory.clearForTests(); setKeys(KEY);
  const systems = [];
  global.fetch = async (url, o) => { const b = JSON.parse(o.body); systems.push(sys(b)); return gem('Sure.'); };
  try {
    const r1 = await chatbot.converse({ jid: DM1, ask: 'remember that I am a teacher in Lagos' });
    assert.match(r1, /I will remember that: "I am a teacher in Lagos"/); assert.strictEqual(systems.length, 0, 'saving a memory needs no AI call');
    const r2 = await chatbot.converse({ jid: DM1, ask: 'remember that my password is hunter2' });
    assert.match(r2, /will not store that/); assert.strictEqual(aimemory.list(DM1).length, 1);
    await chatbot.converse({ jid: DM1, ask: 'suggest a good weekend activity' });
    assert.match(systems[systems.length - 1], /WHAT THIS PERSON ASKED YOU TO REMEMBER[\s\S]*I am a teacher in Lagos/);
    await chatbot.converse({ jid: DM2, ask: 'suggest a good weekend activity' });
    assert.ok(!/teacher in Lagos/.test(systems[systems.length - 1]), 'another person gets nothing of it');
    const g = await chatbot.converse({ jid: GROUP, ask: 'remember that I like cats', who: 'Ada' });
    assert.match(g, /private chats, never in groups/); assert.strictEqual(aimemory.list(GROUP).length, 0);
    await chatbot.converse({ jid: GROUP, ask: 'suggest a good weekend activity', who: 'Ada' });
    assert.ok(!/teacher in Lagos|WHAT THIS PERSON/.test(systems[systems.length - 1]), 'never used in a group');
    const f = await chatbot.converse({ jid: DM1, ask: 'forget everything about me' });
    assert.match(f, /forgotten everything/); assert.strictEqual(aimemory.list(DM1).length, 0);
  } finally { global.fetch = realFetch; setKeys({}); chatbot.forget(DM1); chatbot.forget(DM2); chatbot.forget(GROUP); aimemory.clearForTests(); ai._test.cool.clear(); }
});

test('the aimemory command: list, forget one, forget all, off and on; never in a group', async () => {
  aimemory.clearForTests();
  const cmd = require('../commands/aimemory'); const out = [];
  const run = (jid, ...args) => cmd.run({ jid, args, prefix: '.', reply: async (t) => out.push(t) });
  await run(DM1); assert.match(out.pop(), /remember nothing/);
  aimemory.add(DM1, 'I am a teacher'); aimemory.add(DM1, 'I like football');
  await run(DM1); assert.match(out.pop(), /1\. I am a teacher\n2\. I like football/);
  await run(DM1, 'forget', '1'); assert.match(out.pop(), /Forgotten/); assert.deepStrictEqual(aimemory.list(DM1).map((f) => f.t), ['I like football']);
  await run(DM1, 'off'); assert.strictEqual(aimemory.isOn(DM1), false); assert.strictEqual(aimemory.prompt(DM1), '', 'off: nothing is used'); assert.strictEqual(aimemory.add(DM1, 'x is y').why, 'off');
  await run(DM1, 'on'); assert.match(aimemory.prompt(DM1), /I like football/);
  await run(DM1, 'forget', 'all'); assert.strictEqual(aimemory.list(DM1).length, 0);
  await run(GROUP); assert.match(out.pop(), /private chats only/);
  aimemory.clearForTests();
});

test('a long conversation keeps its meaning: what falls out of the saved messages is summarised, and the summary is used', async () => {
  setKeys(KEY); aimemory.clearForTests();
  const seen = [];
  global.fetch = async (url, o) => {
    const b = JSON.parse(o.body); const s = sys(b); seen.push({ s, text: b.contents.map((c) => c.parts[0].text).join('|') });
    return gem(/You compress conversations/.test(s) ? 'SUMMARY: the person has a dog called Kofi and lives in Enugu.' : 'Noted.');
  };
  const jid = '2348033333333@s.whatsapp.net';
  try {
    await chatbot.converse({ jid, ask: "My dog's name is Kofi and I live in Enugu." });
    for (let i = 0; i < 14; i++) await chatbot.converse({ jid, ask: '2+2' }); // plain arithmetic: answered locally, no AI call, but part of the conversation
    assert.ok(seen.some((x) => /You compress conversations/.test(x.s)), 'a summary was written');
    await chatbot.converse({ jid, ask: "What is my dog's name?" });
    const answerCall = [...seen].reverse().find((x) => !/You compress conversations/.test(x.s));
    assert.match(answerCall.text, /Summary of the earlier conversation: SUMMARY: the person has a dog called Kofi/);
  } finally { global.fetch = realFetch; setKeys({}); chatbot.forget(jid); ai._test.cool.clear(); }
});

test('AI_ONLY forces one provider (used for fair comparisons)', () => {
  setKeys({ gemini: 'AIza-test-key-0000000000', groq: 'gsk_test_key_0000000000' });
  try {
    assert.ok(ai._test.services().length >= 2);
    process.env.AI_ONLY = 'groq'; assert.deepStrictEqual(ai._test.services().map((x) => x.id), ['Groq']);
    process.env.AI_ONLY = 'gemini'; assert.deepStrictEqual(ai._test.services().map((x) => x.id), ['Gemini']);
  } finally { delete process.env.AI_ONLY; setKeys({}); }
});

test('the benchmark: 45 questions in 15 categories, strict automatic checks, scoring and a before/after comparison', async () => {
  assert.strictEqual(bench.ITEMS.length, 45); assert.strictEqual(new Set(bench.ITEMS.map((i) => i.cat)).size, 15);
  assert.ok(bench.ITEMS.every((i) => typeof i.check === 'function' && i.turns.length >= 1));
  for (const item of bench.ITEMS) assert.strictEqual(item.check('', []), false, `an empty answer must not pass: ${item.turns[0]}`);
  const good = { 'What is the capital of Kenya?': 'Nairobi.', 'What is 17.5% of 2,340,000?': '17.5% of 2,340,000 is 409,500.', 'When did Nigeria win the FIFA World Cup in 2010?': 'Nigeria did not win the World Cup in 2010.' };
  const ask = async (t) => good[t] || 'I am not sure.';
  const picked = bench.ITEMS.filter((i) => good[i.turns[i.turns.length - 1]]);
  const results = []; for (const [i, it] of picked.entries()) results.push(await bench.runItem(it, ask, i));
  assert.ok(results.every((r) => r.pass), JSON.stringify(results.map((r) => [r.q, r.pass])));
  const wrong = await bench.runItem(bench.ITEMS[0], async () => 'Lagos', 0); assert.strictEqual(wrong.pass, false);
  const crashed = await bench.runItem(bench.ITEMS[0], async () => { throw new Error('429 rate limit'); }, 0); assert.strictEqual(crashed.pass, false); assert.match(crashed.error, /429/);
  const s = bench.summarise([...results, wrong]); assert.strictEqual(s.total, 4); assert.strictEqual(s.passed, 3);
  const before = { label: 'legacy', results: [{ cat: 'mathematics', pass: false, ms: 1 }, { cat: 'mathematics', pass: true, ms: 1 }] }; const after = { label: 'new', results: [{ cat: 'mathematics', pass: true, ms: 1 }, { cat: 'mathematics', pass: true, ms: 1 }] };
  assert.match(bench.compare(before, after), /mathematics\s+50%\s+100%\s+\+50%/); assert.match(bench.format(s, 'x'), /TOTAL\s+3\/4\s+75%/);
});

test('the benchmark\'s long-conversation items cost almost nothing: their filler turns are answered locally', () => {
  const long = bench.ITEMS.filter((i) => i.cat === 'long conversations');
  assert.strictEqual(long.length, 3);
  const instant = require('../core/aiinstant');
  for (const item of long) { const filler = item.turns.slice(1, -1); assert.ok(filler.length >= 14); assert.ok(filler.every((t) => instant.answer(t) !== null), 'filler is plain arithmetic'); }
});

test('the audit tool: says what to change (missing keys, models that do not exist for the key, rate limits, the best model, weak models)', () => {
  const rec = audit.recommend({ gemini: { key: false, models: [] }, groq: { key: true, models: [{ model: 'openai/gpt-oss-120b', exists: true, score: 4, answered: true, avgMs: 900, status: 200 }, { model: 'qwen/qwen3.6-27b', exists: false }, { model: 'openai/gpt-oss-20b', exists: true, score: 1, answered: true, avgMs: 300, status: 200 }, { model: 'x/y', exists: true, score: 0, answered: false, avgMs: 0, status: 429 }] } }).join('\n');
  assert.match(rec, /Add a free Gemini key/); assert.match(rec, /do not exist for your key[^\n]*qwen\/qwen3\.6-27b/); assert.match(rec, /best model on the probes: openai\/gpt-oss-120b \(4\/4/); assert.match(rec, /openai\/gpt-oss-20b got at most 1/); assert.match(rec, /x\/y answered "rate limited"/);
  assert.match(audit.recommend({ gemini: { key: false, models: [] }, groq: { key: false, models: [] } }).join('\n'), /No AI key is set/);
});
