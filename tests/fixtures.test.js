require('./_setup');
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert');
const store = require('../whatsapp/store');
const sports = require('../commands/sports');

const fixtures = sports.find((c) => c.name === 'fixtures');
const match = (date, home, away, state = 'pre', more = {}) => ({ date, status: { type: { state, name: 'STATUS_SCHEDULED', ...more } }, competitions: [{ timeValid: true, competitors: [{ homeAway: 'away', team: { displayName: away } }, { homeAway: 'home', team: { displayName: home } }] }] });

test('fixtures: the months ahead are read until there are ten, without any key', async () => {
  const real = globalThis.fetch;
  const asked = [];
  const now = Date.parse('2026-12-31T12:00:00Z'); // the last day of a month: the next one must be January, not March
  globalThis.fetch = async (url, options) => {
    asked.push(String(url));
    assert.ok(!Object.keys(options.headers).some((h) => /key/i.test(h)));
    const month = /dates=(\d{6})/.exec(url)[1];
    const events = {
      202612: [match('2026-12-30T15:00Z', 'Old', 'Gone', 'post'), match('2026-12-31T20:00Z', 'Fulham', 'Everton')],
      202701: [match('2027-01-09T15:00Z', 'Leeds United', 'Arsenal'), match('2027-01-02T15:00Z', 'Chelsea', 'Burnley'), match('2027-01-03T15:00Z', 'No', 'Show', 'pre', { name: 'STATUS_POSTPONED' })],
      202702: Array.from({ length: 12 }, (_, i) => match(`2027-02-${String(i + 1).padStart(2, '0')}T15:00Z`, `H${i}`, `A${i}`)),
    }[month] || [];
    return new Response(JSON.stringify({ events }), { status: 200 });
  };
  try {
    const list = await sports.espnFixtures('eng.1', now);
    assert.deepStrictEqual(asked.map((u) => /dates=(\d+)/.exec(u)[1]), ['202612', '202701', '202702']);
    assert.strictEqual(list.length, 10);
    assert.deepStrictEqual(list.slice(0, 4).map((e) => e.competitions[0].competitors[1].team.displayName), ['Fulham', 'Chelsea', 'Leeds United', 'H0']);
    await sports.espnFixtures('eng.1', now + 60000);
    assert.strictEqual(asked.length, 3, 'asked again only after a while');
  } finally {
    globalThis.fetch = real;
  }
});

test('fixtures: the answer names both teams, with the time of the bot\'s region', async () => {
  const real = globalThis.fetch;
  const soon = new Date(Date.now() + 3 * 86400000);
  soon.setUTCHours(18, 30, 0, 0);
  const unknown = match(new Date(soon.getTime() + 86400000).toISOString(), 'Ajax', 'PSV');
  unknown.competitions[0].timeValid = false;
  globalThis.fetch = async () => new Response(JSON.stringify({ events: [match(soon.toISOString(), 'Feyenoord', 'Twente'), unknown] }), { status: 200 });
  const said = [];
  const region = require('../core/clock').zone();
  try {
    store.setRegion('Asia/Tokyo');
    await fixtures.run({ rest: 'eredivisie', prefix: '.', reply: async (t) => said.push(t) });
    assert.match(said[0], /Feyenoord vs Twente/);
    assert.match(said[0], /03:30 AM/, 'half past six in the evening in London is half past three at night in Tokyo');
    assert.match(said[0], /time not known yet\nAjax vs PSV/);
    await fixtures.run({ rest: '', prefix: '.', reply: async (t) => said.push(t) });
    assert.match(said[1], /fixtures epl/);
  } finally {
    globalThis.fetch = real;
    store.setRegion(region);
  }
});

test('no service key is written into the code', () => {
  const root = path.join(__dirname, '..');
  const found = [];
  (function look(dir) {
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', '.git', 'dist', 'data', 'session', 'accounts'].includes(f.name)) continue;
      const p = path.join(dir, f.name);
      if (f.isDirectory()) look(p);
      else if (/\.(js|json|md|txt|yml|env)$/.test(f.name) && /[a-f0-9]{10}msh[a-z0-9]{20}|\bgsk_[A-Za-z0-9]{40}|\bghp_[A-Za-z0-9]{30}|\bsk-[A-Za-z0-9]{32}/.test(fs.readFileSync(p, 'utf8'))) found.push(path.relative(root, p));
    }
  })(root);
  assert.deepStrictEqual(found, []);
});
