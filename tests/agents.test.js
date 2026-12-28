'use strict';
// AGENTS.md is what a coding agent reads first (Codex, OpenCode, Cursor and others). Everything it names must exist, and it stays private.
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SITE = path.join(ROOT, '..', '5afful-pair');
const here = fs.existsSync(path.join(ROOT, 'AGENTS.md')); // the public release has no guide
const guide = here ? fs.readFileSync(path.join(ROOT, 'AGENTS.md'), 'utf8').replace(/\r/g, '') : '';
const only = { skip: here ? false : 'the guide is not in this copy' };
const part = (from, to) => guide.slice(guide.indexOf(`\n## ${from}.`), guide.indexOf(`\n## ${to}.`));
// what stands between `these`, when it looks like a file or a folder
const files = (text) => [...new Set([...text.matchAll(/`([^`\s]+)`/g)].map((m) => m[1]).filter((s) => /^[\w.-]+(\/[\w.-]+)*\/?$/.test(s) && (/\.(js|md|txt|json|html|css|tpl)$/.test(s) || s.endsWith('/'))))];

test('every file and folder of the bot that the guide names is there', only, () => {
  const named = files(part(6, 7));
  assert.ok(named.length > 60, `${named.length} names found`);
  assert.deepStrictEqual(named.filter((f) => !fs.existsSync(path.join(ROOT, f))), []);
});

test('the same for the site, when its folder lies next to this one', { skip: only.skip || (fs.existsSync(SITE) ? false : '5afful-pair is not here') }, () => {
  const named = files(part(7, 8));
  assert.ok(named.length > 20, `${named.length} names found`);
  assert.deepStrictEqual(named.filter((f) => !fs.existsSync(path.join(SITE, f))), []);
});

test('the example command works', only, async () => {
  const code = /```js\n([\s\S]+?)```/.exec(guide)[1];
  const m = { exports: {} };
  new Function('module', code)(m); // eslint-disable-line no-new-func
  const said = [];
  const say = (rest) => m.exports.run({ args: rest.split(' '), rest, prefix: '.', reply: async (t) => said.push(t) });
  await say('');
  await say('Ama');
  assert.match(said[0], /Example: \.hello Ama/);
  assert.match(said[1], /Hello, Ama!/);
  assert.ok(require('../whatsapp/categories').info[m.exports.category], 'the category exists');
});

test('agents read all of it, and it holds nothing secret', only, () => {
  assert.ok(Buffer.byteLength(guide) < 32 * 1024, 'Codex stops reading at 32 KB');
  assert.ok(!/PRIVATE KEY|AIza|gsk_|ghp_|[a-f0-9]{10}msh/.test(guide));
  assert.ok(!/\+?\d{10,}/.test(guide), 'no phone numbers');
  assert.strictEqual(fs.readFileSync(path.join(ROOT, 'CLAUDE.md'), 'utf8').trim(), '@AGENTS.md');
});

test('the guide and the tools of the maker never go into the public release', only, () => {
  const build = fs.readFileSync(path.join(ROOT, 'tools', 'obfuscate.js'), 'utf8');
  for (const f of ['AGENTS.md', 'CLAUDE.md', 'OPENSOURCE.md', 'PAIR-SITE.md', 'config.env', 'tools/release.js']) assert.ok(build.includes(`'${f}'`), f);
});
