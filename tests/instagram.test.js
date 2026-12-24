'use strict';
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const ig = require('../core/instagram');
const ytdlp = require('../core/ytdlp');

const C = 'https://scontent.cdninstagram.com/v';
const embed = (post) => `<script>{"contextJSON":${JSON.stringify(JSON.stringify({ gql_data: { shortcode_media: post } }))}}</script>`;
const photo = (n) => ({ __typename: 'GraphImage', display_url: `${C}/${n}.jpg`, dimensions: { width: 1080 } });
const video = (n) => ({ __typename: 'GraphVideo', is_video: true, display_url: `${C}/${n}.jpg`, ...(n ? { video_url: `${C}/${n}.mp4` } : {}) });
const album = (...nodes) => ({ shortcode: 'ABC', owner: { username: 'jane' }, edge_sidecar_to_children: { edges: nodes.map((node) => ({ node })) } });

test('a video whose length is not known is not skipped, a live stream is', () => {
  assert.strictEqual(ytdlp._filter(1800), 'duration<=?1800 & !is_live');
});

test('the code of a post: every kind of link, but not a share link or a story', () => {
  for (const l of ['https://www.instagram.com/p/ABC/', 'https://instagram.com/reel/ABC/?igsh=x', 'https://www.instagram.com/reels/ABC', 'https://www.instagram.com/jane.d/reel/ABC/']) assert.strictEqual(ig.codeOf(l), 'ABC', l);
  for (const l of ['https://www.instagram.com/share/reel/XYZ', 'https://www.instagram.com/stories/jane/123/', 'https://www.instagram.com/jane/']) assert.strictEqual(ig.codeOf(l), '', l);
});

test('the page: albums in order, a hidden video is counted, and only files of Instagram are taken', () => {
  const p = ig.parse(embed(album(photo(1), video(2), video(0))), 'ABC');
  assert.deepStrictEqual(p, { items: [{ kind: 'image', url: `${C}/1.jpg` }, { kind: 'video', url: `${C}/2.mp4` }], missing: 1, username: 'jane' });
  assert.strictEqual(ig.parse(embed({ shortcode: 'OTHER', ...photo(1) }), 'ABC'), null, 'another post on the page');
  assert.strictEqual(ig.parse(embed({ ...photo(1), display_url: 'https://evil.test/1.jpg' }), 'ABC'), null);
  assert.strictEqual(ig.parse('<html>login</html>', 'ABC'), null);
  const one = ig.parse(`<img class="EmbeddedMediaImage" src="${C}/x.jpg" srcset="${C}/big.jpg 4000w,${C}/ok.jpg 1080w,${C}/cut.jpg?stp=c0.1 1080w">`, 'ABC'); assert.strictEqual(one.items[0].url, `${C}/ok.jpg`);
});

test('sending: everything once, what is lost is said, and nothing sent means yt-dlp goes on', async () => {
  const keep = [ig.look, ig.file]; const sent = []; const said = [];
  const ctx = { sock: { sendMessage: async (j, c) => sent.push(c) }, jid: 'x', msg: {}, reply: async (t) => said.push(t) };
  try {
    ig.look = async () => ({ items: [{ kind: 'image', url: 'a' }, { kind: 'video', url: 'b' }, { kind: 'image', url: 'c' }], missing: 0, username: 'jane' });
    ig.file = async (i) => { if (i.url === 'c') throw new Error('gone'); return { buffer: Buffer.from(i.url), mimetype: i.kind === 'video' ? 'video/mp4' : 'image/jpeg' }; };
    assert.strictEqual(await ig.send(ctx, 'l'), true); assert.deepStrictEqual(sent.map((c) => Object.keys(c)[0]), ['image', 'video']); assert.match(sent[0].caption, /jane/); assert.ok(!sent[1].caption); assert.match(said[0], /1 item /);
    ig.look = async () => ({ items: [], missing: 1, username: '' }); assert.strictEqual(await ig.send(ctx, 'l'), false);
    ig.look = async () => { throw new Error('blocked'); }; assert.strictEqual(await ig.send(ctx, 'l'), false);
    ig.look = async () => ({ items: [{ kind: 'video', url: 'b' }], missing: 0 }); ig.file = async () => { throw Object.assign(new Error('big'), { code: 'TOO_BIG' }); }; await assert.rejects(ig.send(ctx, 'l'), { code: 'TOO_BIG' });
  } finally { [ig.look, ig.file] = keep; }
});
