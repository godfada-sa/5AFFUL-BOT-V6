// Real end-to-end check of the AI's research engine, run on YOUR server with YOUR network and YOUR AI keys.
//   node tools/ai-research-check.js            the 10 standard questions and the follow-ups, each answered like a WhatsApp user would get it
//   node tools/ai-research-check.js "question" one question (or several, one per argument)
// For every question it prints: the plan the AI made (searches, store lookups), every search service and lookup with its HTTP status,
// the evidence that reached the model (with the KIND of source and its date), and the final answer with its sources.
// It uses the same conversation memory as the bot, so follow-ups work. No keys are printed.
const aisearch = require('../core/aisearch');
const chatbot = require('../whatsapp/chatbot');

const STANDARD = [
  "what's the latest iOS version for iPhone",
  "what's the latest stable One UI version",
  "what's the latest Samsung Android version",
  "what's the latest Android version",
  "what's the latest version of OneState RP on Play Store",
  "what's the latest version of OneState RP on App Store",
  'compare the latest OneState RP versions on both stores',
  "what's the latest Node.js version",
  'what are the latest WhatsApp features',
  "what are today's major technology news",
  // follow-ups (they refer to the question before)
  "what's the latest version of OneState RP on Play Store",
  'What about the other platform?',
  'Is that the stable release?',
  'When was it released?',
  'Give me the official source',
];
const args = process.argv.slice(2);
const questions = args.length ? args : STANDARD;
const cut = (s, n) => String(s || '').replace(/\s+/g, ' ').slice(0, n);
const line = (s = '') => process.stdout.write(`${s}\n`);
const quiet = console.log;

(async () => {
  let answered = 0;
  let failed = 0;
  const jid = `research-check-${Date.now()}@s.whatsapp.net`;
  for (const [i, q] of questions.entries()) {
    line(`\n=== ${i + 1}/${questions.length}  /ai ${q}`);
    const before = aisearch.diag.length;
    console.log = () => {}; // the one-line summaries are shown below in full
    let answer = '';
    let error = '';
    try {
      answer = await chatbot.converse({ jid, ask: q });
    } catch (err) {
      error = err.message;
    }
    console.log = quiet;
    const d = aisearch.diag.slice(before).pop();
    if (d) {
      line(`research triggered: ${d.triggered ? 'YES' : 'no'} (${d.reason})${d.retried ? '   second round: YES' : ''}`);
      if (d.plan) line(`plan (${d.plan.from}): platforms [${(d.plan.platforms || []).join(', ')}]${d.plan.reuse ? '  reuses earlier sources' : ''}\n  searches: ${d.plan.queries.map((x) => `"${x}"`).join(' | ') || '(none)'}\n  lookups:  ${d.plan.lookups.join(', ') || '(none)'}`);
      for (const f of d.feeds || []) line(`  search ${String(f.feed).padEnd(16)} HTTP ${String(f.status || 'none').padEnd(5)} ${String(f.count).padStart(2)} results ${String(f.ms).padStart(5)} ms${f.blocked ? '  BLOCKED' : ''}${f.note ? `  (${cut(f.note, 60)})` : ''}`);
      for (const a of d.adapters || []) line(`  lookup ${String(a.adapter).padEnd(28)} HTTP ${String(a.status || 'none').padEnd(5)} ${String(a.ms).padStart(5)} ms${a.note ? `  (${cut(a.note, 50)})` : ''}`);
      line(`  evidence: ${d.results ?? 0} web results (${d.relevant ?? 0} relevant), ${d.structured ?? 0} official/structured items, ${d.pagesRead ?? 0} pages read; model: ${d.service || 'none'}; sources cited: ${d.cited ? 'yes' : 'no'}`);
      if (d.failure) line(`  note: ${cut(d.failure, 140)}`);
    } else {
      line(error ? 'research: not recorded (the AI service failed before the answer; see the reason below)' : 'research triggered: no (answered directly: a basic question needs no search)');
    }
    if (error) {
      failed += 1;
      line(`ANSWER FAILED: ${cut(error, 300)}`);
    } else {
      answered += 1;
      line('ANSWER:');
      answer.split('\n').forEach((l) => line(`  | ${l}`));
    }
  }
  line(`\nSummary: ${answered} answered, ${failed} failed.`);
  line('Send me this whole output if anything looks wrong (BLOCKED searches, HTTP 403/429, "could not check", wrong versions).');
  process.exit(0);
})();
