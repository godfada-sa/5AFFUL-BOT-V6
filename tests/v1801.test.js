require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const envfile = require('../core/envfile');

test('config.env names 5AFFUL only, and the update switch it sets is the SAFFUL one', () => {
  const file = path.join(__dirname, '..', 'config.env');
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /^# 5AFFUL V6/m);
  const env = {};
  envfile.load(file, env);
  assert.strictEqual(env.SAFFUL_NO_UPDATE, '1');
});

test('SAFFUL_NO_UPDATE switches the update on start off', async () => {
  const updater = require('../core/updater');
  const before = process.env.SAFFUL_NO_UPDATE;
  process.env.SAFFUL_NO_UPDATE = '1';
  try {
    assert.strictEqual(await updater.autoUpdateOnStart(), false);
  } finally {
    if (before === undefined) delete process.env.SAFFUL_NO_UPDATE;
    else process.env.SAFFUL_NO_UPDATE = before;
  }
});

test('the data folder follows SAFFUL_DATA and nothing else', () => {
  const paths = path.join(__dirname, '..', 'core', 'paths.js');
  const probe = (env) => require('child_process').execFileSync(process.execPath, ['-e', `console.log(require(${JSON.stringify(paths)}).DATA)`], {
    env: { PATH: process.env.PATH, ...env },
    encoding: 'utf8',
  }).trim();
  const fresh = path.join(os.tmpdir(), 'safful-name-new');
  assert.strictEqual(probe({ SAFFUL_DATA: fresh }), fresh);
  assert.strictEqual(probe({}), path.join(__dirname, '..', 'data'), 'without SAFFUL_DATA the bot uses data/ next to itself');
});

test('a plugin manifest is read from safful-plugin.json', () => {
  const manifest = require('../core/plugins/manifest');
  const base = { manifestVersion: 1, id: 'name-check', version: '1.0.0', apiVersion: 1, name: 'Name check', description: 'Test', author: { name: 'Me' }, permissions: ['chat.send'], commands: [{ name: 'hi', who: 'everyone', description: 'Say hi' }] };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'safful-manifest-'));
  fs.writeFileSync(path.join(dir, 'safful-plugin.json'), JSON.stringify(base));
  fs.writeFileSync(path.join(dir, 'index.js'), 'module.exports = {};');
  const ok = manifest.validate(dir, { botVersion: '1.0.16' });
  assert.strictEqual(ok.ok, true, JSON.stringify(ok.errors));

  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'safful-manifest-none-'));
  const missing = manifest.validate(empty, { botVersion: '1.0.16' });
  assert.strictEqual(missing.ok, false);
  assert.match(missing.errors.join(' '), /safful-plugin\.json is missing/);
});
