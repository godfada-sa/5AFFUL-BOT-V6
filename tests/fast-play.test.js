'use strict';

// play faster when YouTube blocks the server, and dl with the same mirrors. No real network: the sources are replaced.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const safefetch = require('../core/safefetch');
safefetch.assertPublicUrl = async (u) => new URL(u); // the fake servers have no real addresses (set before invidious is loaded)
const ytdlp = require('../core/ytdlp');
const ytsearch = require('../core/ytsearch');
const piped = require('../core/piped');
const invidious = require('../core/invidious');
const freeapis = require('../core/freeapis');
freeapis.getAudio = async () => { throw new Error('free services down'); };
freeapis.getVideo = async () => { throw new Error('free services down'); };
const audius = require('../core/audius');

const real = { getAudio: invidious.getAudio, getVideo: invidious.getVideo, fetch: global.fetch, blocked: ytdlp.youtubeBlocked };
const A = { id: 'AAAAAAAAAAA', title: 'Rema - Calm Down', channel: 'Rema', duration: 239, url: 'https://www.youtube.com/watch?v=AAAAAAAAAAA' };
const B = { id: 'BBBBBBBBBBB', title: 'Rema - Calm Down (Lyrics)', channel: 'Lyrics', duration: 240, url: 'https://www.youtube.com/watch?v=BBBBBBBBBBB' };
const song = (url) => ({ buffer: Buffer.from('x'), mimetype: 'audio/mp4', title: 'T', artist: 'A', duration: '3:00', url });

// log.steps: every source asked, in order ("yt <url>", "inv <id>", "piped <id>")
function setup({ blocked = false, youtube = 'block', inv = 'ok', results = [A, B] } = {}) {
  const log = { steps: [] };
  let isBlocked = blocked;
  ytdlp.youtubeBlocked = () => isBlocked;
  ytsearch.search = async () => results;
  ytdlp.searchFlat = async () => [];
  ytdlp.downloadAudio = async (url) => {
    log.steps.push(`yt ${url}`);
    if (youtube === 'ok') return song(url);
    isBlocked = true; // what the real downloader remembers after "sign in, you are not a bot"
    throw Object.assign(new Error('YouTube blocked this server'), { code: 'BOT_BLOCK' });
  };
  piped.getAudio = async (id) => { log.steps.push(`piped ${id}`); throw new Error('piped down'); };
  invidious.getAudio = async (id) => {
    log.steps.push(`inv ${id}`);
    if (inv === 'ok') return song(`https://www.youtube.com/watch?v=${id}`);
    throw Object.assign(new Error(inv === 'long' ? 'That is longer than 60 minutes.' : 'stream error 403'), inv === 'long' ? { code: 'TOO_LONG' } : {});
  };
  audius.search = async () => [];
  delete require.cache[require.resolve('../commands/play')];
  return { play: require('../commands/play'), log };
}
const ctx = (text) => {
  const out = { sent: [], replies: [] };
  out.args = { sock: { sendMessage: async (j, c) => { out.sent.push(c); return { key: { id: 'K' } }; } }, jid: 'me@s.whatsapp.net', msg: { key: {} }, rest: text, reply: async (t) => { out.replies.push(t); return { ok: 1 }; }, prefix: '.', isOwner: true };
  return out;
};

test.afterEach(() => {
  Object.assign(invidious, { getAudio: real.getAudio, getVideo: real.getVideo });
  ytdlp.youtubeBlocked = real.blocked;
  global.fetch = real.fetch;
});

test('play: once YouTube says "blocked", the second result is NOT tried on YouTube', async () => {
  const { play, log } = setup({ inv: 'fail' });
  await play.run(ctx('rema calm down').args);
  assert.deepStrictEqual(log.steps.filter((s) => s.startsWith('yt')), [`yt ${A.url}`]);
});

test('play: the other sources go FIRST, even when YouTube would work, and YouTube is not asked at all when they work', async () => {
  const { play, log } = setup({ youtube: 'ok' });
  const c = ctx('rema calm down');
  await play.run(c.args);
  assert.strictEqual(log.steps[0], `inv ${A.id}`);
  assert.ok(!log.steps.some((s) => s.startsWith('yt')));
  assert.ok(c.sent.some((m) => m.audio));
});

test('play: Piped and Invidious are asked at the same time, not one after the other', async () => {
  const { play, log } = setup({ blocked: true });
  let release;
  piped.getAudio = (id) => { log.steps.push(`piped ${id}`); return new Promise((_, rej) => { release = () => rej(new Error('down')); }); }; // hangs
  const c = ctx('rema calm down');
  await play.run(c.args);
  assert.ok(c.sent.some((m) => m.audio), 'Invidious answered while Piped was still hanging');
  release();
});

test('play: when every other source fails for both results, YouTube is tried at the end', async () => {
  const { play, log } = setup({ inv: 'fail' });
  const c = ctx('rema calm down');
  await play.run(c.args);
  assert.strictEqual(log.steps[log.steps.length - 1], `yt ${A.url}`);
  assert.ok(log.steps.includes(`inv ${B.id}`));
  assert.match(c.replies.join('\n'), /ytcookies/);
});

test('play: a YouTube link goes to the other sources first; a "too long" from them is said plainly', async () => {
  let { play, log } = setup({ blocked: true });
  let c = ctx('https://youtu.be/AAAAAAAAAAA');
  await play.run(c.args);
  assert.strictEqual(log.steps[0], `inv ${A.id}`);
  assert.ok(!log.steps.some((s) => s.startsWith('yt')));
  ({ play, log } = setup({ blocked: true, inv: 'long' }));
  c = ctx('https://youtu.be/AAAAAAAAAAA');
  await play.run(c.args);
  assert.match(c.replies.join('\n'), /longer than 60 minutes/);
});

test('play: when the other sources fail and YouTube works, the song still arrives', async () => {
  const { play } = setup({ youtube: 'ok', inv: 'fail' });
  const c = ctx('rema calm down');
  await play.run(c.args);
  assert.ok(c.sent.some((m) => m.audio));
});

test('play: a link to another site never goes to the YouTube sources', async () => {
  const { play, log } = setup({ youtube: 'ok' });
  await play.run(ctx('https://www.tiktok.com/@x/video/1').args);
  assert.deepStrictEqual(log.steps, ['yt https://www.tiktok.com/@x/video/1']);
});

// ------------------------------------------------------------------ dl
function setupDl({ youtube = 'block', inv = 'ok' } = {}) {
  const log = { steps: [] };
  ytsearch.search = async () => [A];
  ytdlp.downloadVideo = async (target) => {
    log.steps.push(`yt ${target}`);
    if (youtube === 'ok') return { buffer: Buffer.from('v'), ext: '.mp4', mimetype: 'video/mp4', title: 'T' };
    throw Object.assign(new Error('YouTube blocked this server'), { code: youtube === 'gone' ? 'GONE' : 'BOT_BLOCK' });
  };
  invidious.getVideo = async (id, o) => { log.steps.push(`inv ${id} ${o.maxSeconds}`); if (inv === 'fail') throw new Error('down'); return { buffer: Buffer.from('v'), ext: '.mp4', mimetype: 'video/mp4', title: 'Calm Down', artist: 'Rema', duration: '3:59' }; };
  delete require.cache[require.resolve('../commands/dl')];
  return { dl: require('../commands/dl'), log };
}

test('dl: a YouTube link comes through the other sources as an mp4 video, without asking YouTube', async () => {
  const { dl, log } = setupDl();
  const c = ctx('https://www.youtube.com/watch?v=AAAAAAAAAAA');
  await dl.run(c.args);
  assert.deepStrictEqual(log.steps, [`inv ${A.id} 1800`]);
  assert.ok(c.sent.some((m) => m.video && m.mimetype === 'video/mp4' && /Calm Down/.test(m.caption)));
});

test('dl: a name is looked up on YouTube and comes through the other sources', async () => {
  const { dl, log } = setupDl();
  const c = ctx('rema calm down');
  await dl.run(c.args);
  assert.deepStrictEqual(log.steps, [`inv ${A.id} 1800`]);
  assert.ok(c.sent.some((m) => m.video));
});

test('dl: other sites never use the YouTube sources; when those fail, YouTube itself is tried last', async () => {
  let { dl, log } = setupDl();
  await dl.run(ctx('https://www.tiktok.com/@x/video/1').args);
  assert.deepStrictEqual(log.steps, ['yt https://www.tiktok.com/@x/video/1']);
  ({ dl, log } = setupDl({ youtube: 'ok', inv: 'fail' }));
  const c = ctx('https://youtu.be/AAAAAAAAAAA');
  await dl.run(c.args);
  assert.deepStrictEqual(log.steps, [`inv ${A.id} 1800`, 'yt https://youtu.be/AAAAAAAAAAA']);
  assert.ok(c.sent.some((m) => m.video));
});

// ------------------------------------------------------------------ Invidious video
test('Invidious video: picture and sound are joined into one playable mp4 (real ffmpeg), at most 720p', { skip: !ytdlp.ffmpegLocation() && 'no ffmpeg here' }, async () => {
  const ff = ytdlp.ffmpegLocation();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'invv-'));
  const vf = path.join(dir, 'v.mp4');
  const af = path.join(dir, 'a.m4a');
  execFileSync(ff, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=10', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', vf]);
  execFileSync(ff, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '2', '-c:a', 'aac', af]);
  const files = { '/v720': fs.readFileSync(vf), '/a140': fs.readFileSync(af) };
  const asked = [];
  process.env.INVIDIOUS_INSTANCES = 'https://one.example';
  global.fetch = async (url) => {
    const u = new URL(String(url));
    asked.push(u.pathname);
    if (u.pathname.startsWith('/api/v1/videos/')) {
      return new Response(JSON.stringify({ title: 'Calm Down', author: 'Rema', lengthSeconds: 239, formatStreams: [], adaptiveFormats: [
        { type: 'video/mp4; codecs="avc1.640028"', qualityLabel: '1080p', url: '/v1080', clen: '1000' },
        { type: 'video/mp4; codecs="av01.0.05M.08"', qualityLabel: '720p', url: '/av1', clen: '1000' },
        { type: 'video/mp4; codecs="avc1.4d401f"', qualityLabel: '720p', url: '/v720', clen: String(files['/v720'].length) },
        { type: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 130000, url: '/a140', clen: String(files['/a140'].length) },
      ] }), { headers: { 'content-type': 'application/json' } });
    }
    return files[u.pathname] ? new Response(files[u.pathname]) : new Response('', { status: 404 });
  };
  try {
    const v = await real.getVideo('AAAAAAAAAAA', { maxBytes: 25e6, ffmpeg: ff });
    assert.strictEqual(v.mimetype, 'video/mp4');
    assert.ok(asked.includes('/v720') && asked.includes('/a140'));
    assert.ok(!asked.includes('/v1080') && !asked.includes('/av1'), 'never above 720p, never AV1 (some phones cannot play it)');
    const out = path.join(dir, 'out.mp4');
    fs.writeFileSync(out, v.buffer);
    const probe = execFileSync(ff, ['-v', 'error', '-i', out, '-f', 'null', '-'], { encoding: 'utf8' }); // decodes it fully
    assert.strictEqual(probe.trim(), '');
    const streams = String(require('child_process').spawnSync(ff, ['-i', out]).stderr);
    assert.match(streams, /Video: h264/);
    assert.match(streams, /Audio: aac/);
  } finally {
    delete process.env.INVIDIOUS_INSTANCES;
    invidious._reset();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Invidious video: without ffmpeg a ready-made mp4 with sound is taken', async () => {
  process.env.INVIDIOUS_INSTANCES = 'https://one.example';
  const asked = [];
  global.fetch = async (url) => {
    const u = new URL(String(url));
    asked.push(u.pathname);
    if (u.pathname.startsWith('/api/v1/videos/')) {
      return new Response(JSON.stringify({ title: 'T', lengthSeconds: 60, formatStreams: [{ type: 'video/mp4; codecs="avc1, mp4a"', qualityLabel: '360p', url: '/muxed' }], adaptiveFormats: [{ type: 'video/mp4; codecs="avc1"', qualityLabel: '720p', url: '/v720' }] }));
    }
    return new Response(Buffer.alloc(20000, 1));
  };
  try {
    const v = await real.getVideo('AAAAAAAAAAA', { maxBytes: 25e6 });
    assert.strictEqual(v.buffer.length, 20000);
    assert.ok(asked.includes('/muxed') && !asked.includes('/v720'));
  } finally {
    delete process.env.INVIDIOUS_INSTANCES;
    invidious._reset();
  }
});
