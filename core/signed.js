'use strict';
// Signed updates. A release carries two extra files: release.json (every file of the release with its SHA-256) and release.sig (the
// maker's Ed25519 signature over exactly those bytes). The private keys are never on GitHub. So files that somebody else changed there, or
// a release somebody else made, are refused before anything is written. Signing is done with tools/sign-release.js.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const LIST = 'release.json';
const SIG = 'release.sig';
const NAME = '5afful-v6';
// The public halves: the key in use, and a spare for when that one is lost or stolen. index.js has the same two (a test compares them).
const KEYS = [
  'MCowBQYDK2VwAyEAiYlVwFjMY9b6QD5GgDSwNMN13WDJYp3g54ahL1wJchc=',
  'MCowBQYDK2VwAyEAD9ImnvVS8TCXt71zZD7H9I5uD/ezwH6qKpdT1pc2A44=',
];

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const no = (why) => new Error(`${why} Nothing was changed.`); // "The update ..." is also what the admin page shows (core/maker.js)

function signedBy(bytes, sig, keys) {
  const raw = Buffer.from(String(sig).trim(), 'base64');
  return raw.length === 64 && keys.some((key) => {
    try {
      return crypto.verify(null, bytes, crypto.createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }), raw);
    } catch (err) {
      return false;
    }
  });
}

// files: name -> its bytes. Throws unless the maker signed exactly these files. after: the time of the release that is installed now; an
// older one is refused, so nobody can bring back an old version with a known hole (the maker signs it again to really go back).
function check(files, { keys = KEYS, after = 0 } = {}) {
  let list = null;
  const bytes = files.get(LIST);
  if (bytes && files.has(SIG) && signedBy(bytes, files.get(SIG), keys)) {
    try {
      list = JSON.parse(bytes.toString('utf8'));
    } catch (err) {
      list = null;
    }
  }
  if (!list || list.name !== NAME || !list.files || typeof list.files !== 'object') throw no('The update is not signed by the maker of 5AFFUL V6.');
  if (!(Number(list.time) >= after)) throw no('The update is older than the version on this bot.');
  const names = [...files.keys()].filter((name) => name !== LIST && name !== SIG);
  const wrong = [
    ...names.filter((name) => !Object.hasOwn(list.files, name) || list.files[name] !== sha(files.get(name))),
    ...Object.keys(list.files).filter((name) => !files.has(name)),
  ];
  if (wrong.length) throw no(`The update does not match its signature (${wrong.slice(0, 3).join(', ')}${wrong.length > 3 ? ` and ${wrong.length - 3} more` : ''}).`);
  return list;
}

// the files of an opened zip, without the folder they are in
function fromZip(entries, prefix) {
  const files = new Map();
  for (const e of entries) {
    if (e.isDirectory || !e.entryName.startsWith(prefix)) continue;
    const name = e.entryName.slice(prefix.length);
    if (files.has(name)) throw no(`The update has ${name} twice.`); // which of the two would be installed?
    files.set(name, e.getData());
  }
  return files;
}

// when the installed release was signed. 0 = it has no signature yet
function installedAt(root) {
  try {
    return Number(JSON.parse(fs.readFileSync(path.join(root, LIST), 'utf8')).time) || 0;
  } catch (err) {
    return 0;
  }
}

module.exports = { check, fromZip, installedAt, sha, KEYS, LIST, SIG, NAME };
