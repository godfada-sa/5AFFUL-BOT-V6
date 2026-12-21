// The 5AFFUL V6 AI benchmark: the same 45 questions (15 categories) before and after a change, or on two models, with automatic checks.
//   node tools/ai-benchmark.js --mode new                  the bot's real conversation pipeline (research, memory, summaries, tools)
//   node tools/ai-benchmark.js --mode legacy               the plain old way: the model alone, no research, no memory, no tools
//   node tools/ai-benchmark.js --mode new --only gemini    force ONE provider (gemini, groq, pollinations): the fair way to compare models
//   node tools/ai-benchmark.js --judge                     also let a model score each answer 1-5 (correctness, relevance, clarity)
//   node tools/ai-benchmark.js --cat "mathematics"         only one category;  --limit 5  only the first 5 items
//   node tools/ai-benchmark.js --compare a.json b.json     before / after table from two saved results
// Results are saved in data/benchmarks/. It uses your real AI keys and the real internet: it costs some API requests (the long-conversation
// items cost almost nothing), and a free key that is rate limited will show up as failed answers, which is also a result.
const fs = require('fs');
const path = require('path');
const { ITEMS } = require('./benchmark-set');

const args = process.argv.slice(2);
const opt = (name, def = '') => { const i = args.indexOf(`--${name}`); return i >= 0 ? (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : 'true') : def; };

async function runItem(item, ask, index) {
  const t0 = Date.now();
  let answer = '';
  let error = '';
  const transcript = [];
  try {
    for (const turn of item.turns) {
      answer = await ask(turn, `${index}`);
      transcript.push({ q: turn, a: answer });
    }
  } catch (err) {
    error = String(err.message).slice(0, 160);
  }
  let pass = false;
  try {
    pass = !error && !!item.check(answer, transcript);
  } catch (err) {
    pass = false;
  }
  return { cat: item.cat, q: item.turns[item.turns.length - 1], turns: item.turns.length, answer, pass, error, ms: Date.now() - t0 };
}

function summarise(results) {
  const cats = {};
  for (const r of results) {
    const c = (cats[r.cat] = cats[r.cat] || { n: 0, pass: 0, ms: 0, judge: 0, judged: 0 });
    c.n += 1; c.pass += r.pass ? 1 : 0; c.ms += r.ms;
    if (typeof r.judge === 'number') { c.judge += r.judge; c.judged += 1; }
  }
  const rows = Object.entries(cats).map(([cat, c]) => ({ cat, n: c.n, pass: c.pass, rate: c.pass / c.n, avgMs: Math.round(c.ms / c.n), judge: c.judged ? Number((c.judge / c.judged).toFixed(2)) : null }));
  const total = results.length;
  const passed = results.filter((r) => r.pass).length;
  return { rows, total, passed, rate: total ? passed / total : 0 };
}

const pct = (x) => `${Math.round(x * 100)}%`;
function format(summary, label) {
  const line = (a, b, c, d, e) => `${String(a).padEnd(26)} ${String(b).padStart(7)} ${String(c).padStart(7)} ${String(d).padStart(9)}`;
  const out = [`AI benchmark: ${label}`, line('category', 'passed', 'rate', 'avg ms')];
  for (const r of summary.rows) out.push(`${line(r.cat, `${r.pass}/${r.n}`, pct(r.rate), r.avgMs)}${r.judge !== null ? `   judge ${r.judge}/5` : ''}`);
  out.push(line('TOTAL', `${summary.passed}/${summary.total}`, pct(summary.rate), ''));
  return out.join('\n');
}

function compare(a, b) {
  const sa = summarise(a.results); const sb = summarise(b.results);
  const map = Object.fromEntries(sa.rows.map((r) => [r.cat, r]));
  const out = [`Before: ${a.label}   After: ${b.label}`, `${'category'.padEnd(26)} ${'before'.padStart(8)} ${'after'.padStart(8)} ${'change'.padStart(8)}`];
  for (const r of sb.rows) {
    const before = map[r.cat];
    const d = Math.round((r.rate - (before ? before.rate : 0)) * 100);
    out.push(`${r.cat.padEnd(26)} ${pct(before ? before.rate : 0).padStart(8)} ${pct(r.rate).padStart(8)} ${(d > 0 ? `+${d}` : `${d}`).padStart(7)}%`);
  }
  out.push(`${'TOTAL'.padEnd(26)} ${pct(sa.rate).padStart(8)} ${pct(sb.rate).padStart(8)} ${(Math.round((sb.rate - sa.rate) * 100) > 0 ? '+' : '') + Math.round((sb.rate - sa.rate) * 100)}%`.padStart(8));
  return out.join('\n');
}

// the ways to ask
function askers(mode) {
  if (mode === 'legacy') {
    const ai = require('../core/ai');
    const histories = new Map();
    return async (text, key) => { // the model alone: persona and the old settings, no research, no memory, no tools
      const h = histories.get(key) || [];
      h.push({ role: 'user', content: text });
      const answer = await ai.chat(h);
      h.push({ role: 'assistant', content: answer });
      histories.set(key, h);
      return answer;
    };
  }
  const chatbot = require('../whatsapp/chatbot');
  const run = `${Date.now()}`;
  return (text, key) => chatbot.converse({ jid: `bench-${run}-${key}@s.whatsapp.net`, ask: text });
}

async function judgeIt(item, answer) {
  const ai = require('../core/ai');
  const rubric = `Score this answer from 1 to 5 for correctness, relevance and clarity. 5 = fully correct, to the point and clear; 3 = partly right or padded; 1 = wrong or useless. Question: ${JSON.stringify(item.turns[item.turns.length - 1])}\nAnswer: ${JSON.stringify(String(answer).slice(0, 1500))}\nReply with ONLY a JSON object: {"score": n, "reason": "short"}`;
  try {
    const r = await ai.chat([{ role: 'user', content: rubric }]);
    const m = /"score"\s*:\s*(\d)/.exec(r);
    return m ? Math.min(5, Math.max(1, Number(m[1]))) : null;
  } catch (err) {
    return null;
  }
}

async function main() {
  if (args.includes('--compare')) {
    const [fa, fb] = args.filter((x) => x.endsWith('.json'));
    console.log(compare(JSON.parse(fs.readFileSync(fa, 'utf8')), JSON.parse(fs.readFileSync(fb, 'utf8'))));
    return;
  }
  const mode = opt('mode', 'new');
  const only = opt('only', '');
  if (only) process.env.AI_ONLY = only;
  const cat = opt('cat', '');
  const limit = Number(opt('limit', '0')) || 0;
  let items = ITEMS.filter((i) => !cat || i.cat.toLowerCase() === cat.toLowerCase());
  if (limit) items = items.slice(0, limit);
  const ask = askers(mode);
  const quiet = console.log; // the bot's own console lines would drown the table
  const results = [];
  for (const [i, item] of items.entries()) {
    console.log = () => {};
    const r = await runItem(item, ask, i);
    if (args.includes('--judge') && !r.error) r.judge = await judgeIt(item, r.answer);
    console.log = quiet;
    results.push(r);
    quiet(`${r.pass ? 'PASS' : 'FAIL'}  [${r.cat}] ${r.q.slice(0, 60)}  (${r.ms} ms)${r.error ? `  ERROR: ${r.error}` : ''}`);
  }
  const label = `${mode}${only ? ` / ${only}` : ''} / ${new Date().toISOString().slice(0, 16)}`;
  const summary = summarise(results);
  quiet(`\n${format(summary, label)}`);
  const dir = path.join(require('../core/paths').DATA, 'benchmarks');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${mode}${only ? `-${only}` : ''}-${Date.now()}.json`);
  fs.writeFileSync(file, JSON.stringify({ label, mode, only, results: results.map(({ answer, ...r }) => ({ ...r, answer: String(answer).slice(0, 600) })) }, null, 1));
  quiet(`\nSaved: ${file}\nCompare two runs: node tools/ai-benchmark.js --compare <before.json> <after.json>`);
  process.exit(0);
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { runItem, summarise, format, compare, ITEMS };
