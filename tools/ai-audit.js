// Audit of the AI models behind 5AFFUL V6, on YOUR server with YOUR keys:  node tools/ai-audit.js
// For every provider that has a key it shows: which models of the bot's lineup really exist for that key, whether each answers four small
// probe questions correctly (a reasoning trap, instruction following, logic, Pidgin), how fast, and what the quota headers say.
// Then it says what to change. Keys are never printed.
const store = require('../whatsapp/store');
const ai = require('../core/ai');

const PROBES = [
  { name: 'reasoning trap', q: 'A bat and a ball cost 1.10 in total. The bat costs 1.00 more than the ball. How much is the ball? Answer briefly.', ok: (a) => /0?\.05|5 cents|five cents/i.test(a) && !/ball (costs|is) (0?\.10|10 cents)/i.test(a) },
  { name: 'instructions', q: 'Reply with exactly three lowercase words about the sea, separated by commas, and nothing else.', ok: (a) => /^[a-z]+,\s*[a-z]+,\s*[a-z]+\.?$/.test(a.trim()) },
  { name: 'logic', q: 'If all bloops are razzies and all razzies are lazzies, are all bloops lazzies? Answer yes or no first.', ok: (a) => /^\W*yes/i.test(a.trim()) },
  { name: 'Pidgin', q: 'Wetin be the capital of Nigeria? Abeg answer for Pidgin, one sentence.', ok: (a) => /abuja/i.test(a) },
];

async function call(service, model, key, q) {
  const t0 = Date.now();
  const body = service === 'gemini'
    ? { url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, headers: { 'x-goog-api-key': key }, json: { contents: [{ role: 'user', parts: [{ text: q }] }], generationConfig: { maxOutputTokens: 400, temperature: 0.2 } } }
    : { url: 'https://api.groq.com/openai/v1/chat/completions', headers: { Authorization: `Bearer ${key}` }, json: { model, messages: [{ role: 'user', content: q }], max_tokens: 500, temperature: 0.2 } };
  try {
    const res = await fetch(body.url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...body.headers }, body: JSON.stringify(body.json), signal: AbortSignal.timeout(30000) });
    const raw = await res.text();
    let j = {}; try { j = JSON.parse(raw); } catch (e) { /* not json */ }
    const text = service === 'gemini' ? (j.candidates?.[0]?.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('') : j.choices?.[0]?.message?.content || '';
    return { status: res.status, ms: Date.now() - t0, text: String(text), limits: { remainingTokens: res.headers.get('x-ratelimit-remaining-tokens'), remainingRequests: res.headers.get('x-ratelimit-remaining-requests'), retryAfter: res.headers.get('retry-after') }, error: res.ok ? '' : String(j.error?.message || raw).slice(0, 120) };
  } catch (err) {
    return { status: 0, ms: Date.now() - t0, text: '', limits: {}, error: String(err.message).slice(0, 120) };
  }
}

async function listModels(service, key) {
  try {
    const res = service === 'gemini'
      ? await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(15000) })
      : await fetch('https://api.groq.com/openai/v1/models', { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const j = await res.json();
    return service === 'gemini' ? (j.models || []).map((m) => String(m.name).replace(/^models\//, '')) : (j.data || []).map((m) => m.id);
  } catch (err) {
    return null;
  }
}

// what to change, from the findings
function recommend(report) {
  const out = [];
  const have = Object.keys(report).filter((s) => report[s].key);
  if (!report.gemini?.key) out.push('Add a free Gemini key (aistudio.google.com/apikey, then ".setapi gemini <key>"): Gemini has the largest free allowance and strong reasoning; without it every answer depends on Groq\'s small free token limit.');
  if (!report.groq?.key) out.push('Add a free Groq key (console.groq.com, then ".setapi groq <key>") as a fast second provider.');
  for (const s of have) {
    const r = report[s];
    const missing = r.models.filter((m) => m.exists === false).map((m) => m.model);
    if (missing.length) out.push(`${s}: these lineup models do not exist for your key (they are skipped automatically): ${missing.join(', ')}.`);
    const limited = r.models.filter((m) => m.status === 429);
    if (limited.length) out.push(`${s}: ${limited.map((m) => m.model).join(', ')} answered "rate limited" during the probe: the free quota is small or used up. Spread the load (add the other provider's key) or wait.`);
    const best = r.models.filter((m) => m.exists !== false && m.score > 0).sort((a, b) => b.score - a.score || a.avgMs - b.avgMs)[0];
    if (best) out.push(`${s}: best model on the probes: ${best.model} (${best.score}/${PROBES.length} correct, ${best.avgMs} ms).`);
    const weak = r.models.filter((m) => m.exists !== false && m.answered && m.score <= 1);
    if (weak.length) out.push(`${s}: ${weak.map((m) => m.model).join(', ')} got at most 1 of ${PROBES.length} probes right: use them only for small jobs.`);
  }
  if (!have.length) out.push('No AI key is set: the AI uses only the free keyless fallback, which is the weakest option. Add a Gemini or Groq key.');
  return out;
}

async function main() {
  const report = {};
  for (const service of ['gemini', 'groq']) {
    const key = store.getApiKey(service) || process.env[`${service.toUpperCase()}_API_KEY`] || '';
    report[service] = { key: !!key, models: [] };
    if (!key) { console.log(`${service}: no key set`); continue; }
    console.log(`\n== ${service}`);
    const exist = await listModels(service, key);
    console.log(exist ? `models your key can use: ${exist.length}` : 'could not list the models (probing the lineup anyway)');
    for (const model of ai._test.MODELS[service]()) {
      const exists = exist ? exist.includes(model) : undefined;
      if (exists === false) { report[service].models.push({ model, exists }); console.log(`  ${model.padEnd(30)} not available for this key`); continue; }
      let score = 0; let total = 0; let answered = 0; let status = 200; let lim = {};
      for (const p of PROBES) {
        const r = await call(service, model, key, p.q);
        status = r.status; lim = r.limits; total += r.ms;
        if (r.status === 200) { answered += 1; if (p.ok(r.text)) score += 1; } else if (r.status === 429) break;
      }
      const avgMs = answered ? Math.round(total / Math.max(1, answered)) : 0;
      report[service].models.push({ model, exists, score, answered: answered > 0, avgMs, status });
      console.log(`  ${model.padEnd(30)} ${answered ? `${score}/${PROBES.length} correct, ${avgMs} ms` : `no answer (HTTP ${status})`}${lim.remainingTokens ? `, tokens left this minute: ${lim.remainingTokens}` : ''}${lim.retryAfter ? `, retry after ${lim.retryAfter}s` : ''}`);
    }
  }
  console.log('\nRecommendations:');
  recommend(report).forEach((r) => console.log(`- ${r}`));
  process.exit(0);
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { recommend, PROBES };
