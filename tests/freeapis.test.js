'use strict';

// Free download services for YouTube songs and videos. No real network: fetch is replaced.
const test = require('node:test');
const assert = require('node:assert');
require('../core/safefetch').assertPublicUrl = async (u) => {
  const x = new URL(u);
  if (x.hostname === '10.0.0.1') throw new Error('private address');
  return x;
};
const free = require('../core/freeapis');
const ytdlp = require('../core/ytdlp');
const ytbackup = require('../core/ytbackup');

const ID = 'dQw4w9WgXcQ';
const MP3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(20000, 1)]);
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(20000, 1)]);
const HTML = Buffer.from(`<!doctype html>${'x'.repeat(20000)}`);
const LIMITS = { maxBytes: 1e6, maxSeconds: 600 };
const HOST = { azbry: 'api.azbry.com', faa: 'api-faa.my.id', ziaul: 'apiziaul.vercel.app' };
const realFetch = global.fetch;

// answers: { service: { result, status, hang } }, files: { path: Buffer }
function fake(answers, files = {}) {
  const asked = [];
  global.fetch = async (url, { signal } = {}) => {
    const u = new URL(String(url));
    const name = Object.keys(HOST).find((n) => HOST[n] === u.hostname);
    if (!name) return new Response(files[u.pathname] || '', { status: files[u.pathname] ? 200 : 404 });
    asked.push(name);
    const a = answers[name] || { status: 500 };
    if (a.hang) return new Promise((_, no) => signal.addEventListener('abort', () => { a.stopped = true; no(new Error('stopped')); }));
    return new Response(JSON.stringify({ status: true, result: a.result }), { status: a.status || 200 });
  };
  return asked;
}
test.beforeEach(() => free._set(30));
test.afterEach(() => { global.fetch = realFetch; });

test('a service that fails is followed at once by the next, and its real mp3 is returned', async () => {
  const asked = fake({ faa: { result: { title: 'Song', mp3: 'https://cdn.example/a.mp3' } } }, { '/a.mp3': MP3 });
  const a = await free.getAudio(ID, LIMITS);
  assert.deepStrictEqual(asked, ['azbry', 'faa']);
  assert.deepStrictEqual([a.mimetype, a.title, a.buffer.length, a.url], ['audio/mpeg', 'Song', MP3.length, `https://www.youtube.com/watch?v=${ID}`]);
});

test('a slow service does not hold things up: the next one answers and the slow one is stopped', async () => {
  const slow = { hang: true };
  fake({ azbry: slow, faa: { result: { mp3: 'https://cdn.example/a.mp3' } } }, { '/a.mp3': MP3 });
  await free.getAudio(ID, LIMITS);
  assert.ok(slow.stopped);
});

test('a web page called a song, another video and a private address are all refused', async () => {
  fake({
    azbry: { result: { download: 'https://cdn.example/page' } },
    faa: { result: { mp3: 'https://10.0.0.1/a.mp3' } },
    ziaul: { result: { videoId: 'AAAAAAAAAAA', downloadUrl: 'https://cdn.example/a.mp3' } },
  }, { '/page': HTML, '/a.mp3': MP3 });
  await assert.rejects(free.getAudio(ID, LIMITS), /not a real audio.*private address.*another video/);
});

test('the service that worked is asked first next time', async () => {
  const answers = { ziaul: { result: { downloadUrl: 'https://cdn.example/a.mp3' } } };
  fake(answers, { '/a.mp3': MP3 });
  await free.getAudio(ID, LIMITS);
  const asked = fake(answers, { '/a.mp3': MP3 });
  await free.getAudio(ID, LIMITS);
  assert.deepStrictEqual(asked, ['ziaul']);
});

test('too long and too big are said plainly', async () => {
  fake({ ziaul: { result: { duration: '1:10:00', downloadUrl: 'https://cdn.example/a.mp3' } } }, { '/a.mp3': MP3 });
  await assert.rejects(free.getAudio(ID, LIMITS), (e) => e.code === 'TOO_LONG' && /10 minutes/.test(e.message));
  fake({ ziaul: { result: { downloadUrl: 'https://cdn.example/a.mp4' } } }, { '/a.mp4': Buffer.concat([MP4, Buffer.alloc(2e6)]) });
  await assert.rejects(free.getVideo(ID, { maxBytes: 1048576 }), (e) => e.code === 'TOO_BIG' && /bigger than 1 MB/.test(e.message));
});

test('video: a real mp4 is needed, an mp3 is refused', async () => {
  fake({ faa: { result: { download_url: 'https://cdn.example/a.mp3' } }, ziaul: { result: { title: 'V', duration: '3:33', downloadUrl: 'https://cdn.example/v.mp4' } } }, { '/a.mp3': MP3, '/v.mp4': MP4 });
  const v = await free.getVideo(ID, LIMITS);
  assert.deepStrictEqual([v.ext, v.mimetype, v.title, v.duration], ['.mp4', 'video/mp4', 'V', '3:33']);
});

test('a VP9 video is converted to h264 (real ffmpeg); an h264 one is left alone; a broken one is sent as it came', { skip: !ytdlp.ffmpegLocation() && 'no ffmpeg here' }, async () => {
  const fs = require('fs');
  const path = require('path');
  const { execFileSync, spawnSync } = require('child_process');
  const ff = ytdlp.ffmpegLocation();
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'vp9-'));
  try {
    const make = (codec) => {
      const f = path.join(dir, `${codec}.mp4`);
      execFileSync(ff, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=5', '-t', '1', '-c:v', codec, '-pix_fmt', 'yuv420p', f]);
      return fs.readFileSync(f);
    };
    const out = path.join(dir, 'out.mp4');
    fs.writeFileSync(out, await ytbackup.playable(make('libvpx-vp9'), ff));
    assert.match(String(spawnSync(ff, ['-i', out]).stderr), /Video: h264/);
    const h264 = make('libx264');
    assert.strictEqual(await ytbackup.playable(h264, ff), h264);
    const broken = Buffer.from('ftyp vp09 nonsense');
    assert.strictEqual(await ytbackup.playable(broken, ff), broken);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ytsearch: a result YouTube blocks comes through the backup sources, audio and video', async () => {
  const blocked = async () => { throw Object.assign(new Error('blocked'), { code: 'BOT_BLOCK' }); };
  Object.assign(ytdlp, { downloadAudio: blocked, downloadVideo: blocked, searchFlat: async () => [{ id: ID, title: 'T', channel: 'C', duration: 200, url: `https://www.youtube.com/watch?v=${ID}` }] });
  const asked = [];
  ytbackup.getAudio = async (id) => { asked.push(`a ${id}`); return { buffer: MP3, mimetype: 'audio/mpeg' }; };
  ytbackup.getVideo = async (id) => { asked.push(`v ${id}`); return { buffer: MP4, ext: '.mp4', mimetype: 'video/mp4', title: 'T' }; };
  const cmd = require('../commands/ytsearch');
  const sent = [];
  const run = (rest) => cmd.run({ sock: { sendMessage: async (j, c) => { sent.push(c); return { key: { id: 'K' } }; } }, jid: 'x@s.whatsapp.net', msg: { key: {} }, args: rest.split(' '), rest, reply: async () => {}, prefix: '.', myIds: ['x@s.whatsapp.net'], isOwner: true });
  await run('some song');
  await run('audio 1');
  await run('video 1');
  assert.deepStrictEqual(asked, [`a ${ID}`, `v ${ID}`]);
  assert.ok(sent.some((m) => m.audio) && sent.some((m) => m.video));
});
