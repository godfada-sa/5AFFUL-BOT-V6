'use strict';
// A fresh update that stops before the bot is connected: it is started a second time, and after a second stop the previous version comes back.
// data/rollback (made by core/updater.js) holds the old files, manifest.json, `pending` (time of the update) and, from here:
//   second        the second start was used
//   crash.json    why it stopped, for the admin page. NEVER free text of an error: it could hold something private. Only the kind of
//                 error, the place in the bot's own files, and a few fixed Node messages that are known to be harmless.
//   skip-version  the version that is not installed again by itself
// The supervisor loads this file at its own start, so a broken update cannot break the way back.
const fs = require('fs');
const path = require('path');
const bootnote = require('./bootnote');

const FRESH_MS = 10 * 60 * 1000;
const HARMLESS = /^(Cannot find (module|package) |Cannot access '[\w$]+' before initialization|Cannot (read|set) propert(y|ies) (of|')|[\w$.()]{1,60} is not (a function|defined|a constructor|iterable))/;
const dirOf = (root) => path.join(root, 'data', 'rollback');
const read = (file) => { try { return fs.readFileSync(file, 'utf8').trim(); } catch (err) { return ''; } };

function explain(err, root) {
  const e = err && typeof err === 'object' ? err : {};
  const name = [e.name, e.code].filter((x) => typeof x === 'string' && /^\w{1,40}$/.test(x)).join(' ') || 'Unknown error';
  const base = path.resolve(root).replace(/\\/g, '/');
  const first = String(e.message || '').split('\n')[0].replace(/\\/g, '/');
  let said = HARMLESS.test(first) ? first.split(`${base}/`).join('').slice(0, 80) : '';
  if (/(^|['" ])([A-Za-z]:)?\/|\d{7}/.test(said)) said = ''; // a folder outside the bot, or a long number
  const lines = String(e.stack || '').replace(/\\/g, '/').split('\n');
  const own = lines.map((l) => l.split(`${base}/`)[1]).find((l) => l && !l.startsWith('node_modules/') && /^[\w./-]+\.js:\d+/.test(l));
  const at = own ? ` at ${/^[\w./-]+\.js:\d+/.exec(own)[0]}` : '';
  return `${name}${said ? `: ${said}` : ''}${at}`.slice(0, 160);
}

// the bot process says why it stops; only right after an update
function note(root, reason) {
  try {
    const dir = dirOf(root);
    if (!fs.existsSync(path.join(dir, 'pending'))) return;
    fs.writeFileSync(path.join(dir, 'crash.json'), JSON.stringify({ text: typeof reason === 'string' ? reason : explain(reason, root) }));
  } catch (err) {
    // it only explains
  }
}

function why(root) {
  try { return String(JSON.parse(read(path.join(dirOf(root), 'crash.json'))).text || '').slice(0, 160); } catch (err) { return ''; }
}

const skipped = (root) => read(path.join(dirOf(root), 'skip-version'));
const forgive = (root) => { try { fs.rmSync(path.join(dirOf(root), 'skip-version'), { force: true }); } catch (err) { /* it stays skipped */ } };

// the bot is connected: the update is good
function good(root) {
  for (const f of ['pending', 'second', 'crash.json']) {
    try { if (f !== 'crash.json' || !skipped(root)) fs.rmSync(path.join(dirOf(root), f), { force: true }); } catch (err) { /* not important */ }
  }
}

// the bot process ended badly. 'again' = start it once more, 'back' = the previous version is in place, '' = not about an update
function stopped(root, code, signal) {
  const dir = dirOf(root);
  const pending = path.join(dir, 'pending');
  try {
    if (!fs.existsSync(pending)) return '';
    const age = Date.now() - Number(read(pending));
    if (!(age >= 0 && age < FRESH_MS)) {
      fs.rmSync(pending, { force: true });
      return '';
    }
    if (code === 134 || signal === 'SIGABRT') note(root, 'Stopped by Node, often because the memory was full');
    else if (code === 137 || signal === 'SIGKILL') note(root, 'Stopped by the server, often because the memory was full');
    else if (signal) note(root, `Stopped by the server (${signal})`);
    else if (!why(root)) note(root, `Stopped with code ${code}`);

    const second = path.join(dir, 'second');
    if (!fs.existsSync(second)) {
      fs.writeFileSync(second, '1');
      fs.writeFileSync(pending, String(Date.now()));
      console.log(`\n🔁 The new version stopped on start (${why(root)}). Trying it once more.\n`);
      return 'again';
    }
    fs.rmSync(pending, { force: true });
    fs.rmSync(second, { force: true });
    const manifest = JSON.parse(read(path.join(dir, 'manifest.json')));
    fs.cpSync(path.join(dir, 'files'), root, { recursive: true, force: true });
    for (const rel of manifest.created || []) {
      if (!rel.includes('..')) fs.rmSync(path.join(root, rel), { force: true });
    }
    fs.writeFileSync(path.join(dir, 'skip-version'), String(manifest.to));
    bootnote.write({ type: 'rollback', from: manifest.to, to: manifest.from }); // the owner is told once the bot is back
    console.log(`\n↩️ The update to v${manifest.to} crashed on start. Went back to v${manifest.from}.\n`);
    return 'back';
  } catch (err) {
    console.error('Rollback failed:', err.message);
    return '';
  }
}

module.exports = { explain, note, why, skipped, forgive, good, stopped };
