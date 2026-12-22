'use strict';

// Invidious: YouTube songs through public servers, when YouTube blocks this server. No real network: fetch is replaced.
const test = require('node:test');
const assert = require('node:assert');
const safefetch = require('../core/safefetch');

safefetch.assertPublicUrl = async (u) => new URL(u); // the fake servers have no real addresses
const inv = require('../core/invidious');
const realFetch = global.fetch;
const ID = 'dQw4w9WgXcQ';
const AUDIO = Buffer.alloc(50000, 7);

const video = (over = {}) => ({
  title: 'Rema - Calm Down', author: 'Rema - Topic', lengthSeconds: 239,
  adaptiveFormats: [
    { type: 'audio/webm; codecs="opus"', bitrate: 160000, url: '/latest_version?id=x&itag=251&local=true', clen: '4000000' },
    { type: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 130000, url: '/latest_version?id=x&itag=140&local=true', clen: '3800000' },
    { type: 'video/mp4', bitrate: 900000, url: '/v', clen: '9000000' },
  ],
  ...over,
});

// servers: { 'https://a.example': { info: object|status, file: status } }; the list comes from api.invidious.io
function fake(servers, { list = Object.keys(servers) } = {}) {
  const asked = [];
  global.fetch = async (url) => {
    const u = String(url);
    asked.push(u);
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
    if (u.startsWith('https://api.invidious.io/')) return json(list.map((h) => [h.replace('https://', ''), { type: 'https', api: true }]));
    const base = Object.keys(servers).find((b) => u.startsWith(b));
    if (!base) throw new Error('fetch failed');
    const s = servers[base];
    if (u.includes('/api/v1/videos/')) return typeof s.info === 'number' ? json({ error: 'x' }, s.info) : json(s.info);
    return new Response(s.file === undefined ? AUDIO : '', { status: s.file || 200 });
  };
  return asked;
}

test.afterEach(() => { global.fetch = realFetch; delete process.env.INVIDIOUS_INSTANCES; inv._reset(); });

test('a server that is down is skipped, and the m4a stream of a working one is sent', async () => {
  const asked = fake({ 'https://down.example': { info: 502 }, 'https://good.example': { info: video() } });
  const a = await inv.getAudio(ID, { maxBytes: 25e6 });
  assert.strictEqual(a.mimetype, 'audio/mp4');
  assert.strictEqual(a.buffer.length, AUDIO.length);
  assert.deepStrictEqual([a.title, a.artist, a.duration, a.url], ['Rema - Calm Down', 'Rema', '3:59', `https://www.youtube.com/watch?v=${ID}`]);
  assert.ok(asked.some((u) => u === 'https://good.example/latest_version?id=x&itag=140&local=true'), 'the m4a, through the server itself');
});

test('the server that worked is asked first next time, and the list is not fetched again', async () => {
  fake({ 'https://one.example': { info: 500 }, 'https://two.example': { info: video() } });
  await inv.getAudio(ID, { maxBytes: 25e6 });
  const asked = fake({ 'https://one.example': { info: 500 }, 'https://two.example': { info: video() } });
  assert.strictEqual((await inv.instances())[0], 'https://two.example');
  await inv.getAudio(ID, { maxBytes: 25e6 });
  assert.ok(!asked.some((u) => u.includes('api.invidious.io')));
});

test('a download that fails moves on to the next server that answered', async () => {
  fake({ 'https://a.example': { info: video(), file: 403 }, 'https://b.example': { info: video() } });
  const a = await inv.getAudio(ID, { maxBytes: 25e6 });
  assert.strictEqual(a.buffer.length, AUDIO.length);
});

test('too long, too big, no m4a and a wrong id are refused clearly', async () => {
  fake({ 'https://a.example': { info: video({ lengthSeconds: 4000 }) } });
  await assert.rejects(inv.getAudio(ID, { maxBytes: 25e6, maxSeconds: 1200 }), (e) => e.code === 'TOO_LONG');
  inv._reset();
  fake({ 'https://a.example': { info: video() } });
  await assert.rejects(inv.getAudio(ID, { maxBytes: 1000 }), /no usable audio stream/);
  inv._reset();
  fake({ 'https://a.example': { info: video({ adaptiveFormats: [video().adaptiveFormats[0]] }) } });
  await assert.rejects(inv.getAudio(ID, { maxBytes: 25e6 }), /no usable audio stream/, 'webm alone is not sent: not every phone plays it');
  await assert.rejects(inv.getAudio('../../etc', { maxBytes: 25e6 }), /not a YouTube video/);
});

test('your own servers from INVIDIOUS_INSTANCES are used instead of the list', async () => {
  process.env.INVIDIOUS_INSTANCES = 'https://mine.example/, http://plain.example';
  const asked = fake({ 'https://mine.example': { info: video() } });
  assert.deepStrictEqual(await inv.instances(), ['https://mine.example']);
  await inv.getAudio(ID, { maxBytes: 25e6 });
  assert.ok(!asked.some((u) => u.includes('api.invidious.io')));
});

test('play uses Invidious when YouTube and Piped fail', async () => {
  const ytdlp = require('../core/ytdlp');
  const ytsearch = require('../core/ytsearch');
  const piped = require('../core/piped');
  const audius = require('../core/audius');
  const keep = { search: ytsearch.search, flat: ytdlp.searchFlat, dl: ytdlp.downloadAudio, piped: piped.getAudio, audius: audius.search, inv: inv.getAudio };
  try {
    ytsearch.search = async () => [{ id: 'abcdefghijk', url: 'https://www.youtube.com/watch?v=abcdefghijk', title: 'Rema - Calm Down (Official Music Video)', channel: 'Rema', duration: '3:59', seconds: 239 }];
    ytdlp.searchFlat = async () => [];
    ytdlp.downloadAudio = async () => { throw Object.assign(new Error('Sign in to confirm you are not a bot'), { code: 'BOT_BLOCK' }); };
    piped.getAudio = async () => { throw new Error('no audio'); };
    audius.search = async () => [];
    const used = [];
    inv.getAudio = async (id) => { used.push(id); return { buffer: AUDIO, mimetype: 'audio/mp4', title: 'Calm Down', artist: 'Rema', duration: '3:59', url: 'u' }; };
    delete require.cache[require.resolve('../commands/play')];
    const play = require('../commands/play');
    const sent = [];
    await play.run({ sock: { sendMessage: async (j, c) => { sent.push(c); return {}; } }, jid: 'x@s.whatsapp.net', msg: { key: {} }, rest: 'rema calm down', reply: async () => {}, prefix: '.', isOwner: true });
    assert.deepStrictEqual(used, ['abcdefghijk']);
    assert.ok(sent.some((m) => m.audio === AUDIO));
  } finally {
    Object.assign(ytsearch, { search: keep.search }); Object.assign(ytdlp, { searchFlat: keep.flat, downloadAudio: keep.dl });
    piped.getAudio = keep.piped; audius.search = keep.audius; inv.getAudio = keep.inv;
    delete require.cache[require.resolve('../commands/play')];
  }
});
