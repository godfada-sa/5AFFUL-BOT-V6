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

test('ig and dl: the page first, then RapidAPI, and yt-dlp last', async () => {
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
    assert.deepStrictEqual(steps, ['page', 'rapid', 'page', 'rapid']); assert.ok(sent[0].image && sent[1].image); assert.strictEqual(said.length, 2);
    steps.length = 0; said.length = 0; sent.length = 1;
    global.fetch = async () => { steps.push('rapid'); return answer(500); };
    await require('../commands/ig').run(ctx);
    await require('../commands/dl').run(ctx);
    assert.deepStrictEqual(steps, ['page', 'rapid', 'yt-dlp', 'page', 'rapid', 'yt-dlp']);
    assert.strictEqual(sent.length, 1); assert.strictEqual(said.length, 4);
    steps.length = 0; sent.length = 0;
    global.fetch = async () => { steps.push('rapid'); return answer(200, { type: 'multiple', medias: [{ url: 'https://a/1', type: 'image' }, { url: 'https://a/2', type: 'image' }] }); };
    ig.look = async () => ({ items: [{ kind: 'image', url: 'a' }], missing: 1, username: 'jane' });
    await require('../commands/ig').run(ctx);
    assert.deepStrictEqual(steps, ['rapid'], 'a post the page shows only in part'); assert.strictEqual(sent.length, 2); assert.match(sent[0].caption, /jane/);
    sent.length = 0; ig.look = async () => ({ items: [{ kind: 'image', url: 'a' }], missing: 0, username: '' }); steps.length = 0;
    await require('../commands/ig').run(ctx); assert.deepStrictEqual(steps, [], 'the page had it: no request is used');
  } finally { [ig.look, ig.file, ytdlp.downloadVideo, global.fetch] = keep; store.setApiKey('rapidapi', null); }
});

test('the site: asked without an own key, only its picture and video links are taken, and it rests when it has no key', async () => {
  const online = require('../core/online'); const real = [global.fetch, online.reach]; const asked = [];
  try {
    rapid._reset(); online.reach = () => ({ url: 'https://site.test', id: 'abc' });
    global.fetch = async (u, o) => { asked.push([u, JSON.parse(o.body)]); return answer(200, { username: 'jane', items: [{ kind: 'video', url: 'https://a/1' }, { kind: 'script', url: 'https://a/2' }, { kind: 'image', url: 'file:///x' }] }); };
    assert.deepStrictEqual(await rapid.find('l'), { items: [{ kind: 'video', url: 'https://a/1' }], missing: 0, username: 'jane' });
    assert.deepStrictEqual(asked, [['https://site.test/api/bot/media', { id: 'abc', link: 'l' }]]);
    global.fetch = async () => answer(503, { error: 'x' }); await assert.rejects(rapid.find('l')); assert.strictEqual(rapid.enabled(), false);
    rapid._reset(); online.reach = () => null; assert.strictEqual(rapid.enabled(), false, 'signal off: nothing is sent');
  } finally { [global.fetch, online.reach] = real; rapid._reset(); }
});
