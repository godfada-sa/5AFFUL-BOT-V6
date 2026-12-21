// Real end-to-end check of the AI's web search, run on YOUR server with YOUR network and YOUR keys.
//   node tools/ai-search-check.js                 the 8 standard questions: search only (no AI key needed)
//   node tools/ai-search-check.js --ask           also asks the real AI model and prints the full answer
//   node tools/ai-search-check.js "your question" one question (add --ask for the answer)
// It prints, for every question: was a search triggered, the query, each search service (HTTP status, results, blocked or not),
// the structured data used, the results that reached the model, and (with --ask) the answer, its sources and the model used.
// No keys are ever printed.
const aisearch = require('../core/aisearch');
const aidata = require('../core/aidata');
const ai = require('../core/ai');

const STANDARD = [
  "what's the latest iOS version for iPhone",
  "what's the latest Android version",
  'what are the latest technology news today',
  'who won the latest major football match',
  'what is the current dollar to naira exchange rate',
  'what are the latest features in WhatsApp',
  "what's the latest version of Node.js",
  'what happened in the latest major AI developments',
];

const args = process.argv.slice(2);
const askModel = args.includes('--ask');
const custom = args.filter((a) => !a.startsWith('--'));
const questions = custom.length ? custom : STANDARD;
const line = (s = '') => console.log(s);
const cut = (s, n) => String(s || '').replace(/\s+/g, ' ').slice(0, n);

(async () => {
  let ok = 0;
  let bad = 0;
  for (const [i, q] of questions.entries()) {
    line(`\n=== ${i + 1}/${questions.length}  /ai ${q}`);
    const plan = aisearch.needsSearch(q);
    const query = aisearch.buildQuery(q);
    line(`search triggered: ${plan.need ? 'YES' : 'no'} (${plan.reason})   query: "${query}"`);
    if (plan.need) {
      const trace = { feeds: [], adapters: [] };
      try {
        const ev = await aisearch.evidence(query, { news: aisearch.NEWSY.test(query), trace, question: q, extra: plan.reason === 'product' ? [`${query} latest release notes official`] : [] });
        for (const f of trace.feeds) line(`  feed ${f.feed.padEnd(16)} HTTP ${String(f.status || 'none').padEnd(5)} ${String(f.count).padStart(2)} results  ${String(f.ms).padStart(5)} ms${f.blocked ? '  BLOCKED' : ''}${f.note ? `  (${cut(f.note, 70)})` : ''}`);
        for (const a of trace.adapters) line(`  data ${a.adapter.padEnd(20)} HTTP ${String(a.status || 'none').padEnd(5)} ${String(a.ms).padStart(5)} ms${a.note ? `  (${cut(a.note, 60)})` : ''}`);
        line(`  evidence for the model: ${ev.results.length} results (${trace.structured || 0} structured, ${trace.pagesRead || 0} pages read), via ${ev.provider}`);
        ev.results.slice(0, 4).forEach((r, n) => line(`   [${n + 1}] ${cut(r.title, 70)}${r.date ? ` (${r.date})` : ''}\n       ${r.url}\n       ${cut(r.excerpt || r.snippet, 160)}`));
        ok += 1;
      } catch (err) {
        bad += 1;
        for (const f of trace.feeds) line(`  feed ${f.feed.padEnd(16)} HTTP ${String(f.status || 'none').padEnd(5)} ${String(f.count).padStart(2)} results  ${String(f.ms).padStart(5)} ms${f.blocked ? '  BLOCKED' : ''}${f.note ? `  (${cut(f.note, 70)})` : ''}`);
        line(`  SEARCH FAILED (${err.kind || 'error'}): ${cut(err.message, 300)}`);
      }
    }
    if (askModel) {
      const meta = {};
      try {
        const out = await ai.chat([{ role: 'user', content: q }], { smart: true, meta });
        line(`\n  ANSWER (model: ${meta.service || 'none'}${meta.model ? ` ${meta.model}` : ''}, searched: ${meta.searched ? 'yes' : 'no'}, sources shown: ${meta.sources ? 'yes' : 'no'}):`);
        out.split('\n').forEach((l) => line(`  | ${l}`));
      } catch (err) {
        line(`  ANSWER FAILED: ${cut(err.message, 300)}`);
      }
    }
  }
  line(`\nSummary: ${ok} searches returned evidence, ${bad} failed. (Questions that need no search are not counted.)`);
  if (bad) line('If searches fail with BLOCKED or HTTP 403/429/202, your server address is being refused by that search service: send me this output.');
  process.exit(0);
})();
