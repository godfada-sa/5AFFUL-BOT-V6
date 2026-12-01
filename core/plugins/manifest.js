'use strict';
// Reads and checks a plugin's manifest (version 1, Plugin API 1, stage 1a). A plugin is a folder:
//   safful-plugin.json     what the plugin is, which commands it adds, what it asks permission for
//   <entry file>           the plugin's JavaScript (one file, up to 1 MB)
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const API_VERSION = 1;
const MANIFEST_NAMES = ['safful-plugin.json'];
const manifestFile = (folder) => {
  for (const name of MANIFEST_NAMES) {
    const p = path.join(folder, name);
    if (fs.existsSync(p)) return p;
  }
  return null;
};
const MAX_ENTRY_BYTES = 1024 * 1024;
const PERMISSIONS = ['chat.send', 'storage', 'network', 'group.read', 'schedule', 'owner.notify', 'events.message', 'events.members', 'media.send', 'group.manage', 'chat.react', 'group.admins', 'media.convert', 'user.dm', 'group.members', 'media.read', 'group.invite'];
const EVENTS = { message: 'events.message', 'member.join': 'events.members', 'member.leave': 'events.members', 'member.promote': 'events.members', 'member.demote': 'events.members' };
const WHO = ['everyone', 'admin', 'owner'];
// where the plugin's commands appear in the bot's menu (optional). Keep in step with the pair site's plugin-check.js
const CATEGORIES = ['general', 'group', 'autoreply', 'status', 'watch', 'tools', 'fun', 'games', 'ai', 'budget', 'download', 'effect', 'media', 'audio', 'video', 'editor', 'security', 'lookup', 'other'];
const reId = /^[a-z0-9-]{3,32}$/;
const reCmd = /^[a-z0-9]{2,20}$/;
const reKey = /^[a-z][a-z0-9]{1,19}$/;
const SETTING_TYPES = ['text', 'number', 'toggle', 'choice'];
const reSemver = /^\d+\.\d+\.\d+$/;
const reHost = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

const semverParts = (v) => String(v).split('.').map((n) => parseInt(n, 10) || 0);
const semverGte = (a, b) => { const x = semverParts(a); const y = semverParts(b); for (let i = 0; i < 3; i++) { if (x[i] !== y[i]) return x[i] > y[i]; } return true; };

// taken: Set of command names/aliases already used (built-in commands or other plugins)
function validate(folder, { botVersion, taken } = {}) {
  const errors = [];
  const bad = (m) => errors.push(m);
  let raw;
  const file = manifestFile(folder);
  if (!file) return { ok: false, errors: ['safful-plugin.json is missing'] };
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { return { ok: false, errors: ['safful-plugin.json is missing'] }; }
  if (raw.length > 64 * 1024) return { ok: false, errors: ['safful-plugin.json is too big'] };
  let m;
  try { m = JSON.parse(raw); } catch (e) { return { ok: false, errors: ['safful-plugin.json is not valid JSON'] }; }
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { ok: false, errors: ['safful-plugin.json must be an object'] };

  if (m.manifestVersion !== 1) bad('manifestVersion must be 1');
  if (typeof m.id !== 'string' || !reId.test(m.id)) bad('id must be 3-32 characters: lowercase letters, numbers and dashes');
  if (typeof m.version !== 'string' || !reSemver.test(m.version)) bad('version must look like 1.0.0');
  if (m.apiVersion !== API_VERSION) bad('apiVersion must be ' + API_VERSION);
  if (m.minBotVersion !== undefined && (typeof m.minBotVersion !== 'string' || !reSemver.test(m.minBotVersion))) bad('minBotVersion must look like 1.3.5');
  else if (m.minBotVersion && botVersion && !semverGte(botVersion, m.minBotVersion)) bad('needs 5AFFUL V6 ' + m.minBotVersion + ' or newer');
  if (m.category !== undefined && !CATEGORIES.includes(m.category)) bad('category must be one of: ' + CATEGORIES.join(', '));
  if (typeof m.name !== 'string' || !m.name.trim() || m.name.length > 40) bad('name is required (up to 40 characters)');
  if (typeof m.description !== 'string' || !m.description.trim() || m.description.length > 200) bad('description is required (up to 200 characters)');
  if (!m.author || typeof m.author.name !== 'string' || !m.author.name.trim() || m.author.name.length > 60) bad('author.name is required');
  if (m.pricing !== undefined && !(m.pricing && m.pricing.model === 'free')) bad('only free plugins are supported');
  const events = Array.isArray(m.events) ? m.events : (m.events === undefined ? [] : null);
  if (events === null) bad('events must be a list');

  const perms = Array.isArray(m.permissions) ? m.permissions : (m.permissions === undefined ? [] : null);
  if (perms === null) bad('permissions must be a list');
  else {
    for (const p of perms) if (!PERMISSIONS.includes(p)) bad('unknown permission: ' + String(p).slice(0, 30));
    if (new Set(perms).size !== perms.length) bad('permissions are listed twice');
  }
  for (const ev of events || []) {
    if (typeof ev !== 'string' || !EVENTS[ev]) bad('unknown event: ' + String(ev).slice(0, 30));
    else if (!perms || !perms.includes(EVENTS[ev])) bad('the event ' + ev + ' needs the permission ' + EVENTS[ev]);
  }
  if (events && new Set(events).size !== events.length) bad('an event is listed twice');
  const domains = m.network && Array.isArray(m.network.domains) ? m.network.domains : [];
  if (perms && perms.includes('network')) {
    if (!domains.length || domains.length > 10) bad('network needs 1-10 domains in network.domains');
    for (const d of domains) if (typeof d !== 'string' || !reHost.test(d)) bad('bad domain: ' + String(d).slice(0, 40));
  } else if (domains.length) bad('network.domains needs the network permission');

  const names = new Set();
  const cmds = Array.isArray(m.commands) ? m.commands : [];
  if (m.commands !== undefined && !Array.isArray(m.commands)) bad('commands must be a list');
  if (cmds.length > 20) bad('too many commands (up to 20)');
  for (const c of cmds.slice(0, 20)) {
    if (!c || typeof c !== 'object') { bad('a command entry is not valid'); continue; }
    const all = [c.name, ...(Array.isArray(c.aliases) ? c.aliases : [])];
    if (c.aliases !== undefined && (!Array.isArray(c.aliases) || c.aliases.length > 5)) bad('aliases must be a list of up to 5');
    for (const n of all) {
      if (typeof n !== 'string' || !reCmd.test(n)) { bad('bad command name: ' + String(n).slice(0, 20)); continue; }
      if (names.has(n)) bad('command name used twice: ' + n);
      if (taken && taken.has(n)) bad('the command name "' + n + '" is already used by the bot or another plugin');
      names.add(n);
    }
    if (!WHO.includes(c.who)) bad('command ' + c.name + ': who must be everyone, admin or owner');
    if (typeof c.description !== 'string' || !c.description.trim() || c.description.length > 120) bad('command ' + c.name + ': description is required (up to 120 characters)');
    if (c.usage !== undefined && (typeof c.usage !== 'string' || c.usage.length > 120)) bad('command ' + c.name + ': usage is too long');
  }
  // settings: options the owner can change with `.plugin option` (the bot builds the screens, the plugin has no settings code). Keep in step with the pair site's plugin-check.js
  const setts = Array.isArray(m.settings) ? m.settings : [];
  if (m.settings !== undefined && !Array.isArray(m.settings)) bad('settings must be a list');
  if (setts.length > 10) bad('too many settings (up to 10)');
  const outSetts = []; const seenKeys = new Set();
  for (const t of setts.slice(0, 10)) {
    if (!t || typeof t !== 'object' || typeof t.key !== 'string' || !reKey.test(t.key) || seenKeys.has(t.key)) { bad('a setting needs its own key: a lowercase letter, then letters and numbers (up to 20)'); continue; }
    seenKeys.add(t.key); const k = t.key;
    if (!SETTING_TYPES.includes(t.type)) { bad('setting ' + k + ': type must be text, number, toggle or choice'); continue; }
    if (typeof t.label !== 'string' || !t.label.trim() || t.label.length > 60) bad('setting ' + k + ': label is required (up to 60 characters)');
    if (t.description !== undefined && (typeof t.description !== 'string' || t.description.length > 120)) bad('setting ' + k + ': description is too long (up to 120 characters)');
    if (t.perGroup !== undefined && typeof t.perGroup !== 'boolean') bad('setting ' + k + ': perGroup must be true or false');
    const o = { key: k, type: t.type, label: String(t.label || '').trim().slice(0, 60), description: String(t.description || '').slice(0, 120), perGroup: t.perGroup === true };
    if (t.type === 'toggle') { if (typeof t.default !== 'boolean') bad('setting ' + k + ': default must be true or false'); o.default = t.default === true; }
    else if (t.type === 'number') {
      const lo = t.min === undefined ? 0 : t.min; const hi = t.max === undefined ? 1000000 : t.max;
      if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi || Math.abs(lo) > 1e9 || Math.abs(hi) > 1e9) bad('setting ' + k + ': min and max are not valid');
      else if (typeof t.default !== 'number' || !Number.isFinite(t.default) || t.default < lo || t.default > hi) bad('setting ' + k + ': default must be a number between min and max');
      o.min = lo; o.max = hi; o.default = t.default;
    } else if (t.type === 'choice') {
      const opts = Array.isArray(t.options) ? t.options : [];
      if (opts.length < 2 || opts.length > 10 || opts.some((x) => typeof x !== 'string' || !x.trim() || x.length > 30) || new Set(opts.map((x) => x.toLowerCase())).size !== opts.length) bad('setting ' + k + ': options must be 2 to 10 different short texts');
      else if (typeof t.default !== 'string' || !opts.includes(t.default)) bad('setting ' + k + ': default must be one of the options');
      o.options = opts.slice(0, 10); o.default = t.default;
    } else {
      const max = t.maxLength === undefined ? 100 : t.maxLength;
      if (!Number.isInteger(max) || max < 1 || max > 200) bad('setting ' + k + ': maxLength must be 1-200');
      else if (typeof t.default !== 'string' || t.default.length > max || /[\u0000-\u001f\u007f]/.test(t.default)) bad('setting ' + k + ': default must be plain text within maxLength');
      o.maxLength = max; o.default = t.default;
    }
    outSetts.push(o);
  }
  const sched = Array.isArray(m.schedules) ? m.schedules : [];
  if (m.schedules !== undefined && !Array.isArray(m.schedules)) bad('schedules must be a list');
  if (sched.length) {
    if (!perms || !perms.includes('schedule')) bad('schedules need the schedule permission');
    if (sched.length > 5) bad('too many schedules (up to 5)');
    const ids = new Set();
    for (const s of sched.slice(0, 5)) {
      if (!s || typeof s.id !== 'string' || !reCmd.test(s.id) || ids.has(s.id)) { bad('bad or repeated schedule id'); continue; }
      ids.add(s.id);
      if (!Number.isInteger(s.everyMinutes) || s.everyMinutes < 1 || s.everyMinutes > 10080) bad('schedule ' + s.id + ': everyMinutes must be 1-10080');
    }
  }
  if (!cmds.length && !sched.length && !(events && events.length)) bad('the plugin needs at least one command, schedule or event');

  // the entry file stays inside the plugin folder
  let entrySha = null; let source = null;
  const entry = typeof m.entry === 'string' ? m.entry : 'index.js';
  const full = path.resolve(folder, entry);
  if (!/^[\w.\-/]{1,80}$/.test(entry) || entry.includes('..') || !full.startsWith(path.resolve(folder) + path.sep)) bad('entry must be a file inside the plugin folder');
  else {
    try {
      const real = fs.realpathSync(full);
      if (!real.startsWith(fs.realpathSync(folder) + path.sep)) bad('entry must be a file inside the plugin folder');
      else {
        const st = fs.statSync(real);
        if (!st.isFile()) bad('entry is not a file');
        else if (st.size > MAX_ENTRY_BYTES) bad('the plugin file is bigger than 1 MB');
        else { source = fs.readFileSync(real, 'utf8'); entrySha = crypto.createHash('sha256').update(source).update(raw).digest('hex'); }
      }
    } catch (e) { bad('the entry file ' + entry + ' is missing'); }
  }
  if (errors.length) return { ok: false, errors: errors.slice(0, 8) };
  const manifest = {
    id: m.id, version: m.version, apiVersion: API_VERSION, name: m.name.trim(), description: m.description.trim(), author: { name: m.author.name.trim() },
    category: m.category || null, permissions: perms || [], network: { domains }, entry,
    commands: cmds.map((c) => ({ name: c.name, aliases: c.aliases || [], who: c.who, description: c.description.trim(), usage: c.usage || '', groupOnly: !!c.groupOnly })),
    events: (events || []).slice(),
    schedules: sched.map((s) => ({ id: s.id, everyMinutes: s.everyMinutes })),
    settings: outSetts,
  };
  return { ok: true, errors: [], manifest, source, entrySha };
}
module.exports = { validate, CATEGORIES, PERMISSIONS, EVENTS, API_VERSION, semverGte };
