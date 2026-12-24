'use strict';
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const rapid = require('../core/rapidapi');
const ig = require('../core/instagram');
const ytdlp = require('../core/ytdlp');
const store = require('../whatsapp/store');

const V = (url, quality) => ({ url, type: 'video', extension: 'mp4', quality });
const answer = (status, body) => ({ status, ok: status === 200, json: async () => body });
const KEY = 'test-key-000000000001';

test('one post: the best quality of the video; an album: everything; sound and odd links are left out', () => {
  assert.deepStrictEqual(rapid.pick({ author: 'jane', medias: [V('https://a/1', '360p'), V('https://a/2', '1080p'), { url: 'https://a/3', type: 'audio' }, { url: 'https://a/4', type: 'image' }] }), { items: [{ kind: 'video', url: 'https://a/2' }], missing: 0, username: 'jane' });
  assert.strictEqual(rapid.pick({ type: 'multiple', medias: [V('https://a/1'), { url: 'https://a/2', type: 'image' }, V('http://a/3')] }).items.length, 2);
  for (const d of [null, {}, { medias: [] }, { medias: [{ url: 'https://a/3', type: 'audio' }] }]) assert.strictEqual(rapid.pick(d), null);
});

test('without a key nothing is asked; a used-up key makes way for the next one and rests', async () => {
  const real = global.fetch; const look = ig.look; const used = [];
  try {
    rapid._reset(); ig.look = async () => null;
    global.fetch = async (u, o) => { used.push(o.headers['x-rapidapi-key']); return used.at(-1) === KEY ? answer(429) : answer(200, { medias: [V('https://a/1')] }); };
    assert.strictEqual(await ig.send({}, 'https://www.instagram.com/reel/ABC/'), false);
    assert.strictEqual(used.length, 0);
    store.setApiKey('rapidapi', KEY); process.env.RAPIDAPI_KEYS = 'second-key, ';
    assert.strictEqual((await rapid.find('l')).items.length, 1); await rapid.find('l');
    assert.deepStrictEqual(used, [KEY, 'second-key', 'second-key']);
  } finally { global.fetch = real; ig.look = look; store.setApiKey('rapidapi', null); delete process.env.RAPIDAPI_KEYS; }
});

test('ig and dl: RapidAPI is asked first, and when it fails the page and yt-dlp follow', async () => {
  const keep = [ig.look, ig.file, ytdlp.downloadVideo, global.fetch]; const steps = []; const sent = []; const said = [];
  const link = 'https://www.instagram.com/reel/ABC/';
  const ctx = { sock: { sendMessage: async (j, c) => sent.push(c) }, jid: 'x', msg: {}, rest: link, prefix: '.', reply: async (t) => said.push(t) };
  try {
    rapid._reset(); store.setApiKey('rapidapi', KEY);
    ig.look = async () => { steps.push('page'); return null; };
    ig.file = async () => ({ buffer: Buffer.from('jpg'), mimetype: 'image/jpeg' });
    ytdlp.downloadVideo = async () => { steps.push('yt-dlp'); throw new Error('login required'); };
    global.fetch = async () => { steps.push('rapid'); return answer(200, { medias: [{ url: 'https://a/1', type: 'image' }] }); };
    await require('../commands/ig').run(ctx);
    await require('../commands/dl').run(ctx);
    assert.deepStrictEqual(steps, ['rapid', 'rapid']); assert.ok(sent[0].image && sent[1].image); assert.strictEqual(said.length, 2);
    steps.length = 0; said.length = 0; sent.length = 1;
    global.fetch = async () => { steps.push('rapid'); return answer(500); };
    await require('../commands/ig').run(ctx);
    await require('../commands/dl').run(ctx);
    assert.deepStrictEqual(steps, ['rapid', 'page', 'yt-dlp', 'rapid', 'page', 'yt-dlp']);
    assert.strictEqual(sent.length, 1); assert.strictEqual(said.length, 4);
  } finally { [ig.look, ig.file, ytdlp.downloadVideo, global.fetch] = keep; store.setApiKey('rapidapi', null); }
});
