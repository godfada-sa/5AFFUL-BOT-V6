'use strict';
// The plugin store. The pairing site publishes a list (/api/store) with, for every plugin, a fingerprint (SHA-256) of its two files.
// The bot downloads the files, checks the fingerprints, checks the manifest and that it asks for exactly the permissions the list
// announced, and only then shows the owner the install screen. Nothing about the bot or its owner is sent: these are public files.
// A download waits in data/plugins-staging until the owner confirms, so an update that is not confirmed never touches the running copy.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const manifestLib = require('./manifest');
const { DATA } = require('../paths');

const CACHE_MS = 10 * 60 * 1000;
const MAX_LIST = 1024 * 1024;
const RE_ID = /^[a-z0-9-]{3,32}$/;
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const stagingDir = () => path.join(DATA, 'plugins-staging');
const siteUrl = () => String(process.env.SAFFUL_SITE_URL || require('../../config').pairSiteUrl || '').trim().replace(/\/+$/, '');
const fail = (why, extra) => Object.assign(new Error(why), { why }, extra);

let cache = null; // { at, url, list }

async function getText(url, max, fetchImpl) {
  let res;
  try {
    // a sleeping free host can take most of a minute to wake up
    res = await (fetchImpl || globalThis.fetch)(url, { headers: { 'user-agent': '5AFFUL-Bot' }, signal: AbortSignal.timeout(60000) });
  } catch (err) { throw fail('unreachable'); }
  if (res.status === 404) throw fail('unknown');
  if (!res.ok) throw fail('unreachable');
  const text = await res.text();
  if (Buffer.byteLength(text) > max) throw fail('tampered');
  return text;
}

// the plugins in the store: [{ id, name, version, description, author, category, permissions, domains, commands, files }]
async function list({ fresh = false, fetchImpl } = {}) {
  const url = siteUrl();
  if (!/^https?:\/\//i.test(url)) throw fail('unreachable');
  if (!fresh && cache && cache.url === url && Date.now() - cache.at < CACHE_MS) return cache.list;
  let j;
  try { j = JSON.parse(await getText(`${url}/api/store`, MAX_LIST, fetchImpl)); } catch (err) { throw err.why ? err : fail('unreachable'); }
  const rows = (Array.isArray(j && j.plugins) ? j.plugins : []).filter((p) => p && RE_ID.test(String(p.id)) && typeof p.version === 'string' && p.files);
  cache = { at: Date.now(), url, list: rows };
  return rows;
}

// downloads one plugin into the staging folder and returns { folder, entry }
async function download(id, { taken, botVersion, fetchImpl } = {}) {
  if (!RE_ID.test(String(id))) throw fail('unknown');
  const row = (await list({ fresh: true, fetchImpl })).find((p) => p.id === id);
  if (!row) throw fail('unknown');
  const base = `${siteUrl()}/store/${id}`;
  const [manifestRaw, source] = await Promise.all([getText(`${base}/safful-plugin.json`, 64 * 1024, fetchImpl), getText(`${base}/index.js`, 1024 * 1024, fetchImpl)]);
  if (sha(manifestRaw) !== row.files.manifest || sha(source) !== row.files.entry) throw fail('tampered');
  const folder = path.join(stagingDir(), id);
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'safful-plugin.json'), manifestRaw);
  fs.writeFileSync(path.join(folder, 'index.js'), source);
  const v = manifestLib.validate(folder, { botVersion, taken });
  const drop = (e) => { fs.rmSync(folder, { recursive: true, force: true }); return e; };
  if (!v.ok) throw drop(fail('invalid', { errors: v.errors }));
  const same = (a, b) => JSON.stringify([...(a || [])].sort()) === JSON.stringify([...(b || [])].sort());
  if (v.manifest.id !== id || v.manifest.version !== row.version || v.manifest.entry !== 'index.js' || !same(v.manifest.permissions, row.permissions) || !same(v.manifest.network.domains, row.domains)) throw drop(fail('tampered'));
  fs.writeFileSync(path.join(folder, '.from-store'), row.version);
  return { folder, row };
}

module.exports = { list, download, stagingDir, siteUrl, _reset: () => { cache = null; } };
