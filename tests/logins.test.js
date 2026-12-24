'use strict';
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const jar = require('../core/cookiejar');
const ytdlp = require('../core/ytdlp');
const store = require('../whatsapp/store');
const media = require('../whatsapp/media');
const cmd = require('../commands/ytcookies');

const FILE = path.join(require('../core/paths').DATA, 'cookies.txt');
const line = (site, name, value, exp = 1893456000) => `.${site}\tTRUE\t/\tTRUE\t${exp}\t${name}\t${value}`;
const file = (...lines) => `# Netscape HTTP Cookie File\n${lines.join('\n')}\n`;
const YT = file(line('youtube.com', 'SID', 'made-up-yt'));
const IG = file(`#HttpOnly_${line('instagram.com', 'sessionid', 'made-up-ig')}`, line('instagram.com', 'csrftoken', 'made-up'));
const put = (text) => { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, text); };

async function run(args, sent) {
  const said = [];
  const keep = [media.findDocument, media.download];
  media.findDocument = () => (sent === undefined ? null : { source: {} });
  media.download = async () => Buffer.from(sent);
  try { await cmd.run({ sock: {}, jid: 'x', msg: {}, args, prefix: '.', botIds: [], reply: async (t) => said.push(t) }); } finally { [media.findDocument, media.download] = keep; }
  return said.join('\n');
}
test.beforeEach(() => { fs.rmSync(FILE, { force: true }); store.setAuto('cookiewho', undefined); });
test.after(() => fs.rmSync(FILE, { force: true }));

test('logins of several sites are kept side by side, replaced and removed one by one, and never shown', async () => {
  assert.match(await run([], YT), /YouTube/); const said = await run([], IG); assert.match(said, /Instagram/); assert.ok(!said.includes('made-up'));
  assert.deepStrictEqual(jar.inspect(fs.readFileSync(FILE, 'utf8')).sites, ['youtube.com', 'instagram.com']);
  await run([], IG.replace('made-up-ig', 'newer')); const now = fs.readFileSync(FILE, 'utf8'); assert.ok(now.includes('newer') && !now.includes('made-up-ig') && now.includes('made-up-yt'));
  const info = await run([]); assert.match(info, /YouTube, Instagram/); assert.match(info, /owner only/); assert.ok(!/made-up|newer/.test(info));
  await run(['remove', 'instagram']); assert.strictEqual(fs.readFileSync(FILE, 'utf8').includes('instagram'), false);
  await run(['remove']); assert.ok(!fs.existsSync(FILE) && !fs.existsSync(`${FILE}.bak`), 'no copy is left behind');
  assert.match(await run([], 'hello instagram.com'), /does not look like/); assert.ok(!fs.existsSync(FILE));
});

test('only the owner uses the logins until everybody is chosen', async () => {
  assert.strictEqual(ytdlp.loginFor(true), true); assert.strictEqual(ytdlp.loginFor(false), false);
  await run(['who', 'all']); assert.strictEqual(ytdlp.loginFor(false), true);
  await run(['who', 'owner']); assert.strictEqual(ytdlp.loginFor(false), false);
});

test('without the login a link gets no cookies, and YouTube only its own', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'login-'));
  try {
    put(jar.merge(YT, IG)); const ig = 'https://www.instagram.com/reel/ABC/';
    assert.deepStrictEqual(ytdlp.cookieArgs(ig, true, dir), ['--cookies', FILE]);
    for (const l of [ig, 'https://notyoutube.com/x', 'https://youtube.com.evil.test/x']) assert.deepStrictEqual(ytdlp.cookieArgs(l, false, dir), [], l);
    for (const l of ['https://www.youtube.com/redirect?q=https://www.instagram.com/reel/ABC/', 'a song name']) {
      const [flag, own] = ytdlp.cookieArgs(l, false, dir); assert.strictEqual(flag, '--cookies'); assert.notStrictEqual(own, FILE);
      const text = fs.readFileSync(own, 'utf8'); assert.ok(text.includes('made-up-yt') && !text.includes('instagram'), l);
    }
    put(IG); assert.deepStrictEqual(ytdlp.cookieArgs('https://youtu.be/x', false, dir), [], 'no YouTube login saved');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('ig, dl, tiktok and play say who is asking', async () => {
  const src = (n) => fs.readFileSync(path.join(__dirname, '..', 'commands', `${n}.js`), 'utf8');
  for (const n of ['ig', 'dl', 'tiktok', 'play', 'medianew']) assert.match(src(n), /login: (ytdlp\.)?loginFor\((ctx\.)?isOwner\)/, n);
});
