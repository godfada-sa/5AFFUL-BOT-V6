#!/usr/bin/env node
'use strict';

// Signs a release, so that bots accept it (core/signed.js). Without this step every bot from 1.8.0 on refuses the update.
//
//   node tools/sign-release.js <folder of the public repo> [key file]
//   node tools/sign-release.js --new-keys <folder>       makes the two keys, once
//
// The folder must be the git folder of the public repo with the new files in it: they are staged, listed the way GitHub will send them
// (a Windows checkout has other line endings), signed, and checked with the code the bots use. Commit and push after that.
// The private keys stay outside every repo. Whoever has one can make updates, and when both are lost bots can never be updated again.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const AdmZip = require('adm-zip');
const signed = require('../core/signed');

const ROOT = path.join(__dirname, '..');
const DEFAULT_KEY = process.env.SAFFUL_SIGNING_KEY || path.join(ROOT, '..', 'signing-keys', 'update-key.private.pem');
const publicOf = (key) => crypto.createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64');
const inRepo = (dir) => {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', '--is-inside-work-tree'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() === 'true';
  } catch (err) {
    return false;
  }
};

function newKeys(dir) {
  fs.mkdirSync(dir, { recursive: true });
  if (inRepo(dir)) throw new Error('That folder is inside a git repo. Private keys must never be in one.');
  return ['update-key.private.pem', 'update-key-spare.private.pem'].map((name) => {
    const { privateKey } = crypto.generateKeyPairSync('ed25519');
    fs.writeFileSync(path.join(dir, name), privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 }); // wx: never over an old key
    return { name, public: publicOf(privateKey) };
  });
}

// the files as GitHub will send them: what is staged, without a change of line endings
function staged(dir) {
  const git = (...args) => execFileSync('git', ['-C', dir, '-c', 'core.autocrlf=false', '-c', 'core.eol=lf', ...args], { maxBuffer: 500 * 1024 * 1024 });
  const tree = git('write-tree').toString().trim();
  const entries = new AdmZip(git('archive', '--format=zip', tree)).getEntries().filter((e) => !e.isDirectory);
  return signed.fromZip(entries, '');
}

function sign(dir, key, keys = signed.KEYS) {
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  const top = path.resolve(git('rev-parse', '--show-toplevel'));
  if (top.toLowerCase() !== fs.realpathSync.native(path.resolve(dir)).toLowerCase() && top.toLowerCase() !== path.resolve(dir).toLowerCase()) throw new Error('Give the main folder of the public repo.');
  if (!keys.includes(publicOf(key))) throw new Error('The bots do not know this key, so they would refuse the release.');
  git('add', '-A');
  const files = staged(dir);
  const before = signed.installedAt(dir);
  files.delete(signed.LIST);
  files.delete(signed.SIG);
  const { version } = JSON.parse(files.get('package.json').toString('utf8'));
  const list = { name: signed.NAME, version, time: Math.max(Date.now(), before + 1), files: Object.fromEntries([...files.keys()].sort().map((name) => [name, signed.sha(files.get(name))])) };
  const bytes = Buffer.from(`${JSON.stringify(list, null, 1)}\n`);
  fs.writeFileSync(path.join(dir, signed.LIST), bytes);
  fs.writeFileSync(path.join(dir, signed.SIG), `${crypto.sign(null, bytes, key).toString('base64')}\n`);
  git('add', signed.LIST, signed.SIG);
  signed.check(staged(dir), { keys, after: before }); // exactly what a bot will do with it
  return { version, files: files.size };
}

if (require.main === module) {
  try {
    const [first, second] = process.argv.slice(2);
    if (first === '--new-keys' && second) {
      for (const k of newKeys(path.resolve(second))) console.log(`${k.name}  public half: ${k.public}`);
    } else if (first) {
      const file = path.resolve(second || DEFAULT_KEY);
      if (inRepo(path.dirname(file))) throw new Error('The key file is inside a git repo. Move it out of there first.');
      const r = sign(path.resolve(first), crypto.createPrivateKey(fs.readFileSync(file)));
      console.log(`Signed v${r.version}: ${r.files} files. Commit and push it now.`);
    } else {
      console.log('node tools/sign-release.js <folder of the public repo> [key file]');
      process.exitCode = 1;
    }
  } catch (err) {
    console.error(`Not signed: ${err.message}`);
    process.exitCode = 1;
  }
}

module.exports = { sign, newKeys, publicOf, staged, DEFAULT_KEY };
