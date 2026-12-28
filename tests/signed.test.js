require('./_setup');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('child_process');
const AdmZip = require('adm-zip');
const signed = require('../core/signed');
const tool = require('../tools/sign-release');

const ROOT = path.join(__dirname, '..');
const { privateKey: maker } = crypto.generateKeyPairSync('ed25519');
const { privateKey: thief } = crypto.generateKeyPairSync('ed25519');
const keys = [tool.publicOf(maker)];
const NOT_SIGNED = /The update is not signed by the maker/;

// a release as the signing tool makes it. change(files) can meddle with it afterwards
function release(files, { key = maker, time = 1000, name = signed.NAME, change } = {}) {
  const all = new Map(Object.entries(files).map(([n, t]) => [n, Buffer.from(t)]));
  const list = Buffer.from(JSON.stringify({ name, version: '9.9.9', time, files: Object.fromEntries([...all].map(([n, b]) => [n, signed.sha(b)])) }));
  all.set(signed.LIST, list);
  all.set(signed.SIG, Buffer.from(crypto.sign(null, list, key).toString('base64')));
  if (change) change(all);
  return all;
}
const FILES = { 'package.json': '{"version":"9.9.9"}', 'core/a.js': 'module.exports = 1;', 'commands/b.js': 'module.exports = 2;' };
const refuse = (files, why, opts) => assert.throws(() => signed.check(files, { keys, ...opts }), why);

test('a release the maker signed is accepted, also with the spare key', () => {
  assert.strictEqual(signed.check(release(FILES), { keys }).version, '9.9.9');
  assert.doesNotThrow(() => signed.check(release(FILES), { keys: ['broken', tool.publicOf(thief), keys[0]] }));
});
test('no signature, somebody else\'s signature or a damaged one is refused', () => {
  refuse(new Map(Object.entries(FILES).map(([n, t]) => [n, Buffer.from(t)])), NOT_SIGNED);
  refuse(release(FILES, { key: thief }), NOT_SIGNED);
  refuse(release(FILES, { change: (f) => f.delete(signed.SIG) }), NOT_SIGNED);
  refuse(release(FILES, { change: (f) => f.delete(signed.LIST) }), NOT_SIGNED);
  for (const bad of ['', 'AAAA', 'not base64 at all', Buffer.alloc(64).toString('base64')]) refuse(release(FILES, { change: (f) => f.set(signed.SIG, Buffer.from(bad)) }), NOT_SIGNED);
  refuse(release(FILES, { name: 'another-bot' }), NOT_SIGNED);
  assert.throws(() => signed.check(release(FILES)), NOT_SIGNED, 'a key made for this test means nothing to a real bot');
});
test('a list that was changed after signing is refused, even by one character', () => {
  refuse(release(FILES, { change: (f) => f.set(signed.LIST, Buffer.concat([f.get(signed.LIST), Buffer.from(' ')])) }), NOT_SIGNED);
  refuse(release(FILES, { change: (f) => { const l = JSON.parse(f.get(signed.LIST)); f.set('core/a.js', Buffer.from('evil()')); l.files['core/a.js'] = signed.sha(f.get('core/a.js')); f.set(signed.LIST, Buffer.from(JSON.stringify(l))); } }), NOT_SIGNED);
});
test('a changed, extra or missing file is refused and named', () => {
  refuse(release(FILES, { change: (f) => f.set('core/a.js', Buffer.from('evil()')) }), /does not match its signature \(core\/a\.js\)/);
  refuse(release(FILES, { change: (f) => f.set('commands/evil.js', Buffer.from('evil()')) }), /\(commands\/evil\.js\)/);
  refuse(release(FILES, { change: (f) => f.set('Core/a.js', Buffer.from('evil()')) }), /\(Core\/a\.js\)/, 'another spelling is another file');
  refuse(release(FILES, { change: (f) => f.set('../outside.js', Buffer.from('evil()')) }), /outside/);
  refuse(release(FILES, { change: (f) => f.set('constructor', Buffer.from('evil()')) }), /\(constructor\)/);
  refuse(release(FILES, { change: (f) => f.delete('commands/b.js') }), /\(commands\/b\.js\)/);
  refuse(release(FILES, { change: (f) => { for (let i = 0; i < 9; i += 1) f.set(`x${i}.js`, Buffer.from('')); } }), /x0\.js, x1\.js, x2\.js and 6 more/);
});
test('an old release cannot be brought back, the same one can be installed again', () => {
  refuse(release(FILES, { time: 999 }), /The update is older/, { after: 1000 });
  refuse(release(FILES, { time: 'later' }), /The update is older/, { after: 1000 });
  assert.doesNotThrow(() => signed.check(release(FILES, { time: 1000 }), { keys, after: 1000 }));
});
test('a file that is in the zip twice is refused', () => {
  const e = (entryName, text) => ({ entryName, isDirectory: false, getData: () => Buffer.from(text) });
  assert.throws(() => signed.fromZip([e('bot/a.js', 'good'), e('bot/a.js', 'evil')], 'bot/'), /has a\.js twice/);
  assert.deepStrictEqual([...signed.fromZip([e('bot/a.js', 'good'), e('other/a.js', 'not installed')], 'bot/').keys()], ['a.js']);
});

test('the installer has the same keys and checks before it writes', () => {
  const text = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');
  const own = [...text.slice(text.indexOf('const SIGNING_KEYS')).split(']')[0].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.deepStrictEqual(own, signed.KEYS);
  assert.strictEqual(signed.KEYS.length, 2);
  for (const k of signed.KEYS) assert.strictEqual(crypto.createPublicKey({ key: Buffer.from(k, 'base64'), format: 'der', type: 'spki' }).asymmetricKeyType, 'ed25519');
  assert.ok(text.indexOf('signatureProblem(files) :') < text.indexOf('= unpack(files)'));
});
test('no private key is in the project', () => {
  const found = [];
  (function look(dir) {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', '.git', 'dist'].includes(f.name)) continue;
      const p = path.join(dir, f.name);
      if (f.isDirectory()) look(p);
      else if (fs.statSync(p).size < 2e6 && /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(fs.readFileSync(p, 'latin1'))) found.push(path.relative(ROOT, p));
    }
  })(ROOT);
  assert.deepStrictEqual(found, []);
});

// the whole way: the real tool signs a real git folder, the real updater installs it into a small bot in a temporary folder
test('signed with the tool, installed by the updater; anything else changes nothing', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'signed-'));
  const put = (dir, files) => { for (const [n, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true }); fs.writeFileSync(path.join(dir, n), t); } };
  const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const real = (n) => fs.readFileSync(path.join(ROOT, n), 'utf8');
    const bot = path.join(tmp, 'bot');
    const base = {
      'core/updater.js': real('core/updater.js'), 'core/signed.js': real('core/signed.js'), 'core/brand.js': real('core/brand.js'), 'core/integrity.js': real('core/integrity.js'), 'core/bootnote.js': 'module.exports = { write() {} };',
      'core/boot.js': '', 'whatsapp/store.js': 'module.exports = { getAutoUpdate: () => true };', 'whatsapp/connection.js': '', 'whatsapp/handler.js': '', 'config.js': 'module.exports = {};', 'index.js': '', 'supervisor.js': '',
    };
    put(bot, { ...base, 'package.json': '{"version":"1.0.0"}', 'commands/old.js': 'old', 'data/mine.json': 'mine' });
    const repo = path.join(tmp, 'repo');
    fs.mkdirSync(repo);
    git(repo, 'init', '-q');
    git(repo, 'config', 'core.autocrlf', 'true'); // as on Windows: the working copy has other line endings than what GitHub sends
    put(repo, { ...base, 'package.json': '{"version":"1.1.0"}', 'commands/new.js': 'module.exports = 1;\r\n// a line\r\n', 'removed-files.txt': 'commands/old.js\n', 'notes.private.txt': 'stays here', '.gitattributes': '*.private.* export-ignore\n' });
    const made = tool.sign(repo, maker, keys);
    assert.strictEqual(made.version, '1.1.0');
    git(repo, 'commit', '-qm', 'one');
    // GitHub's own line endings (LF), in a folder named after the branch
    const zipOf = (rev) => git(repo, '-c', 'core.autocrlf=false', '-c', 'core.eol=lf', 'archive', '--format=zip', '--prefix=bot-main/', rev);
    const good = zipOf('HEAD');
    assert.ok(!new AdmZip(good).getEntry('bot-main/notes.private.txt'));
    const install = (zip, k = keys) => {
      const file = path.join(tmp, 'u.zip');
      fs.writeFileSync(file, zip);
      const code = `require(${JSON.stringify(path.join(bot, 'core', 'updater.js'))}).applyUpdate({ buffer: require('fs').readFileSync(${JSON.stringify(file)}) }, { keys: ${JSON.stringify(k)} }).then((r) => console.log('done', r.version, r.files), (e) => console.log(e.message))`;
      return spawnSync(process.execPath, ['-e', code], { env: { ...process.env, NODE_PATH: path.dirname(path.dirname(require.resolve('adm-zip/package.json'))) }, encoding: 'utf8' }).stdout.trim();
    };
    const all = () => { const out = {}; (function look(d) { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) look(p); else out[path.relative(bot, p).replace(/\\/g, '/')] = fs.readFileSync(p, 'utf8'); } })(bot); return out; };

    const before = all();
    const bad = new AdmZip(good); bad.updateFile('bot-main/core/boot.js', Buffer.from('evil()'));
    const extra = new AdmZip(good); extra.addFile('bot-main/commands/evil.js', Buffer.from('evil()'));
    const bare = new AdmZip(good); bare.deleteFile('bot-main/release.sig');
    assert.match(install(bad.toBuffer()), /does not match its signature \(core\/boot\.js\)\. Nothing was changed\./);
    assert.match(install(extra.toBuffer()), /\(commands\/evil\.js\)/);
    assert.match(install(bare.toBuffer()), NOT_SIGNED);
    assert.match(install(good, signed.KEYS), NOT_SIGNED, 'the real bot does not know the key of this test');
    assert.deepStrictEqual(all(), before, 'a refused update must not touch a single file');

    assert.match(install(good), /^done 1\.1\.0 \d+$/);
    const now = all();
    assert.strictEqual(now['commands/new.js'], 'module.exports = 1;\n// a line\n');
    assert.ok(!('commands/old.js' in now) && now['data/mine.json'] === 'mine' && now['release.sig']);

    // a newer one, then the first one again: that is what somebody would do who cannot sign but wants an old hole back
    put(repo, { 'package.json': '{"version":"1.2.0"}' });
    tool.sign(repo, maker, keys);
    git(repo, 'commit', '-qm', 'two');
    assert.match(install(zipOf('HEAD')), /^done 1\.2\.0/);
    assert.match(install(good), /The update is older/);
    assert.strictEqual(JSON.parse(all()['package.json']).version, '1.2.0');
    // the maker really goes back: the old files, signed again
    put(repo, { 'package.json': '{"version":"1.1.0"}' });
    tool.sign(repo, maker, keys);
    git(repo, 'commit', '-qm', 'back');
    assert.match(install(zipOf('HEAD')), /^done 1\.1\.0/);

    assert.throws(() => tool.sign(repo, thief, keys), /do not know this key/);
    assert.throws(() => tool.newKeys(path.join(repo, 'k')), /inside a git repo/);
    assert.deepStrictEqual(tool.newKeys(path.join(tmp, 'k')).length, 2);
    assert.throws(() => tool.newKeys(path.join(tmp, 'k')), /EEXIST/, 'an old key is never overwritten');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// the installer people download from the site: the real file, only with the address and the keys of this test in it
test('the installer refuses what the maker did not sign, and installs what he did', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'install-'));
  const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: ['ignore', 'pipe', 'pipe'] });
  const put = (dir, files) => { for (const [n, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true }); fs.writeFileSync(path.join(dir, n), t); } };
  try {
    const archive = path.join(tmp, 'official.tar.gz');
    const url = require('url').pathToFileURL(archive).href;
    let text = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8').replace("'https://github.com/godfada-sa/5AFFUL-BOT-V6'", JSON.stringify(url));
    for (const k of signed.KEYS) text = text.replace(k, keys[0]);
    assert.ok(text.includes(url) && !signed.KEYS.some((k) => text.includes(k)));
    const panel = path.join(tmp, 'panel');
    put(panel, { 'index.js': text });
    const run = (...args) => spawnSync(process.execPath, ['index.js', ...args], { cwd: panel, env: { ...process.env, BOT_NO_START: '1', BOT_SKIP_NPM: '1', BOT_ARCHIVE_URL: '' }, encoding: 'utf8' });
    const has = (n) => fs.existsSync(path.join(panel, n));

    const repo = path.join(tmp, 'repo');
    fs.mkdirSync(repo);
    git(repo, 'init', '-q');
    const long = `core/${'deep/'.repeat(24)}a-file-with-a-long-name.js`; // tar keeps names over 100 letters in another way
    put(repo, { 'package.json': '{"version":"2.0.0"}', 'supervisor.js': '// one', 'launcher.js': '', 'commands/menu.js': '', 'whatsapp/audiosticker.js': '', [long]: '1' });
    const pack = () => fs.writeFileSync(archive, git(repo, '-c', 'core.autocrlf=false', 'archive', '--format=tar.gz', '--prefix=5AFFUL-BOT-V6-main/', 'HEAD'));
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'not signed');
    pack();
    let r = run();
    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /refused: it is not signed by the maker[\s\S]*Nothing was installed/);
    assert.ok(!has('supervisor.js') && !has('package.json'), 'not one file was written');

    tool.sign(repo, maker, keys);
    git(repo, 'commit', '-qm', 'signed');
    const first = git(repo, 'rev-parse', 'HEAD').toString().trim();
    pack();
    r = run();
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.ok(has('supervisor.js') && has(long) && has('release.sig'));

    // somebody gets into GitHub and changes one file: a working panel keeps what it has
    put(repo, { 'supervisor.js': 'evil()' });
    git(repo, 'commit', '-qam', 'evil');
    pack();
    fs.writeFileSync(path.join(panel, 'index.js'), text);
    r = run('--update');
    assert.match(r.stdout, /its files do not match its signature\. Using the installed files/);
    assert.strictEqual(fs.readFileSync(path.join(panel, 'supervisor.js'), 'utf8'), '// one');
    assert.strictEqual(r.status, 0);

    // a newer release, and after it the first one again
    put(repo, { 'supervisor.js': '// two' });
    tool.sign(repo, maker, keys);
    git(repo, 'commit', '-qam', 'two');
    pack();
    run('--update');
    assert.strictEqual(fs.readFileSync(path.join(panel, 'supervisor.js'), 'utf8'), '// two');
    git(repo, 'reset', '-q', '--hard', first);
    pack();
    r = run('--update');
    assert.match(r.stdout, /older than the version on this panel/);
    assert.strictEqual(fs.readFileSync(path.join(panel, 'supervisor.js'), 'utf8'), '// two');

    // an owner who set his own link knows what he does
    const own = path.join(tmp, 'mine.tar.gz');
    git(repo, 'rm', '-q', 'release.sig', 'release.json');
    git(repo, 'commit', '-qm', 'my own build');
    pack();
    fs.renameSync(archive, own);
    const mine = spawnSync(process.execPath, ['index.js', '--update'], { cwd: panel, env: { ...process.env, BOT_NO_START: '1', BOT_SKIP_NPM: '1', BOT_ARCHIVE_URL: require('url').pathToFileURL(own).href }, encoding: 'utf8' });
    assert.match(mine.stdout, /your own archive link/);
    assert.strictEqual(fs.readFileSync(path.join(panel, 'supervisor.js'), 'utf8'), '// one');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
