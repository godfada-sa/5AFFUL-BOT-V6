require('./_setup');
const crypto = require('crypto');
const test = require('node:test');
const assert = require('node:assert');
const { validateEntries, isNewer } = require('../core/updater');

const entry = (name, text) => ({ entryName: `bot/${name}`, isDirectory: false, getData: () => Buffer.from(text) });
const good = () => {
  const hash = crypto.createHash('sha256').update('SAFFUL').digest('hex');
  return [
    entry('index.js', 'module.exports = 1;'), entry('supervisor.js', 'module.exports = 2;'), entry('package.json', '{"version":"1.0.0"}'), entry('core/boot.js', ''),
    entry('core/brand.js', "module.exports = { botName: 'SAFFUL' };"), entry('core/integrity.js', `const EXPECTED = '${hash}';`),
    entry('whatsapp/connection.js', ''), entry('whatsapp/handler.js', ''),
  ];
};

test('a complete update is accepted', () => {
  assert.doesNotThrow(() => validateEntries(good(), 'bot/'));
});
test('a file that starts with a #! line is accepted (index.js and start.js do)', () => {
  const files = [...good().filter((e) => !e.entryName.endsWith('index.js')), entry('index.js', '#!/usr/bin/env node\nrequire("./supervisor.js");')];
  assert.doesNotThrow(() => validateEntries(files, 'bot/'));
});
test('a syntax error, a missing file, a bad package.json or a changed name is rejected', () => {
  assert.throws(() => validateEntries([...good(), entry('commands/x.js', 'const = ;')], 'bot/'), /syntax error/);
  assert.throws(() => validateEntries(good().slice(1), 'bot/'), /index\.js is missing/);
  assert.throws(() => validateEntries([...good().filter((e) => !e.entryName.endsWith('package.json')), entry('package.json', '{oops')], 'bot/'), /package\.json/);
  assert.throws(() => validateEntries([...good().filter((e) => !e.entryName.endsWith('brand.js')), entry('core/brand.js', "module.exports = { botName: 'Other' };")], 'bot/'), /integrity/);
});
test('an update that loads a file it does not contain is rejected (Cannot find module)', () => {
  const broken = [...good(), entry('core/scheduler.js', "const market = require('./market');"), entry('core/clock.js', 'module.exports = 1;')];
  assert.throws(() => validateEntries(broken, 'bot/'), /scheduler\.js needs \.\/market/);
  const fine = [...good(), entry('core/scheduler.js', "const c = require('./clock'); const b = require('../whatsapp/handler'); require('fs'); const x = require('./other');"), entry('core/clock.js', ''), entry('core/other.js', '')];
  assert.doesNotThrow(() => validateEntries(fine, 'bot/'));
});
test('versions are compared', () => {
  assert.ok(isNewer('0.2.10', '0.2.9'));
  assert.ok(!isNewer('0.2.9', '0.2.10'));
});

test('the update is found from the pushed files of the repo, no zip needed', async () => {
  const { getLatest } = require('../core/updater');
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    asked.push(String(url));
    const u = String(url);
    if (u.includes('/main/package.json')) return new Response(JSON.stringify({ version: '9.9.9' }), { status: 200 });
    if (u.includes('/main/changelog.txt')) return new Response('SAFFUL v9.9.9\nnotes', { status: 200 });
    return new Response('nope', { status: 404 });
  };
  try {
    process.env.UPDATE_REPO = 'someone/Bot';
    const info = await getLatest();
    assert.strictEqual(info.ok, true);
    assert.strictEqual(info.latest, '9.9.9');
    assert.strictEqual(info.available, true);
    assert.strictEqual(info.source, 'branch');
    assert.strictEqual(info.url, 'https://codeload.github.com/someone/Bot/zip/refs/heads/main');
    assert.match(info.notes, /notes/);
    assert.ok(!asked.some((u) => u.includes('safful-latest.zip')), 'the zip file is not even looked at');

    // nothing on the main branch: the old zip file way still works as a fallback (404 for package.json, zip is not valid here, so it ends clearly)
    globalThis.fetch = async () => new Response('nope', { status: 404 });
    const none = await getLatest();
    assert.strictEqual(none.ok, false);
  } finally {
    globalThis.fetch = real;
    delete process.env.UPDATE_REPO;
  }
});

// v0.7.11 shipped commands/market.js while removed.txt still listed it, so every update deleted the new market and herald commands
test('removed-files.txt (the public list) never lists a file that the project contains, and removed.txt matches it', () => {
  const fs = require('fs');
  const path = require('path');
  const root = path.join(__dirname, '..');
  const read = (name) => fs.readFileSync(path.join(root, name), 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  const listed = read('removed-files.txt');
  assert.ok(listed.length > 0);
  const present = listed.filter((rel) => fs.existsSync(path.join(root, rel)));
  assert.deepStrictEqual(present, [], 'these files are shipped but also listed as removed');
  // the private removed.txt (only in the owner's copy) must not hold anything that the public list lacks
  if (fs.existsSync(path.join(root, 'removed.txt'))) {
    const missing = read('removed.txt').filter((rel) => !listed.includes(rel));
    assert.deepStrictEqual(missing, [], 'removed.txt has paths that removed-files.txt (what bots really read) does not');
  }
});
test('an update never deletes a file it ships itself, but still removes old files', () => {
  const { filesToRemove } = require('../core/updater');
  const text = '# old\ncommands/market.js\ncore/economy.js\n../evil.js\nconfig.js\ndata/x.json\n';
  assert.deepStrictEqual(filesToRemove(text, new Set(['commands/market.js'])), ['core/economy.js']);
  assert.deepStrictEqual(filesToRemove(text), ['commands/market.js', 'core/economy.js'], 'without the guard it would delete it');
});
test('a package.json with a UTF-8 BOM is read, not called broken', () => {
  const { parseJson, inspectZip, validateEntries } = require('../core/updater');
  const AdmZip = require('adm-zip');
  assert.deepStrictEqual(parseJson('\uFEFF{"version":"9.9.9"}'), { version: '9.9.9' });

  const zip = new AdmZip();
  zip.addFile('bot/package.json', Buffer.from('\uFEFF{"version":"9.9.9"}', 'utf8'));
  zip.addFile('bot/changelog.txt', Buffer.from('notes', 'utf8'));
  const info = inspectZip(zip.toBuffer());
  assert.strictEqual(info.version, '9.9.9');
  assert.strictEqual(info.prefix, 'bot/');
  assert.strictEqual(info.notes, 'notes');

  const files = [...good().filter((e) => !e.entryName.endsWith('package.json')), entry('package.json', '\uFEFF{"version":"1.0.0"}')];
  assert.doesNotThrow(() => validateEntries(files, 'bot/'));
});
test('a package.json that is really broken is still refused', () => {
  const { inspectZip } = require('../core/updater');
  const AdmZip = require('adm-zip');
  const zip = new AdmZip();
  zip.addFile('bot/package.json', Buffer.from('{oops', 'utf8'));
  assert.throws(() => inspectZip(zip.toBuffer()), /broken package\.json/);
});
test('the package.json that gets published carries no BOM (a BOM breaks .update)', () => {
  const fs = require('fs');
  const path = require('path');
  const buf = fs.readFileSync(path.join(__dirname, '..', 'package.json'));
  assert.notDeepStrictEqual([...buf.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'strip the BOM before publishing');
});

// GitHub, played by a table of files. Everything else is "not found"
async function withGitHub(files, run) {
  const real = globalThis.fetch;
  const asked = [];
  globalThis.fetch = async (url) => {
    const name = String(url).split('?')[0].replace(/^https:\/\/raw\.githubusercontent\.com\/someone\/Bot\//, '');
    asked.push(name);
    return name in files ? new Response(files[name], { status: 200 }) : new Response('nope', { status: 404 });
  };
  process.env.UPDATE_REPO = 'someone/Bot';
  try {
    return await run(asked);
  } finally {
    globalThis.fetch = real;
    delete process.env.UPDATE_REPO;
  }
}

test('the zip in the repo is found when the files are not there (it asked for a name that did not exist)', async () => {
  const { getLatest } = require('../core/updater');
  const AdmZip = require('adm-zip');
  const zip = new AdmZip();
  zip.addFile('bot/package.json', Buffer.from('{"version":"9.9.9"}'));
  const info = await withGitHub({ 'main/safful-latest.zip': zip.toBuffer() }, () => getLatest());
  assert.deepStrictEqual([info.ok, info.latest, info.source, info.available], [true, '9.9.9', 'repo', true]);
});

test('an older version is offered only when the maker signed it later than the one installed here', async () => {
  const { getLatest } = require('../core/updater');
  const signed = require('../core/signed');
  const keep = signed.installedAt;
  const old = { 'main/package.json': '{"version":"0.0.1"}', 'main/changelog.txt': 'old' };
  try {
    signed.installedAt = () => 0;
    assert.strictEqual((await withGitHub(old, () => getLatest())).available, true, 'a bot without a signature: as before');
    signed.installedAt = () => 1000;
    const ask = async (list) => (await withGitHub(list === undefined ? old : { ...old, 'main/release.json': list }, () => getLatest())).available;
    assert.strictEqual(await ask(undefined), false, 'the others still have a version from before signatures');
    assert.strictEqual(await ask('{"time":1000}'), false);
    assert.strictEqual(await ask('{oops'), false);
    assert.strictEqual(await ask('{"time":1001}'), true);
    await withGitHub({ 'main/package.json': '{"version":"99.0.0"}' }, async (asked) => {
      assert.strictEqual((await getLatest()).available, true);
      assert.ok(!asked.includes('main/release.json'), 'a newer version needs no extra question');
    });
  } finally {
    signed.installedAt = keep;
  }
});
