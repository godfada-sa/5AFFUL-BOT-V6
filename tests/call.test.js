'use strict';
// ".call": the bot places a call and plays the saved clip. The call add-on is a stand-in here, so this checks the
// bot's own logic, not a real WhatsApp call. The add-on itself is only proven on a real phone.
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const ca = require('../whatsapp/callanswer');
const cmd = require('../commands/call');

const Status = { Offering: 'offering', Active: 'active', Ended: 'ended' };
const made = [];
const player = (type) => () => {
  const p = new EventEmitter();
  p.play = () => { made.push(type); setImmediate(() => p.emit('idle')); };
  p.stop = () => {};
  return p;
};

function callFor(after, calls) {
  const c = new EventEmitter();
  c.status = Status.Offering;
  c.subscribe = () => {};
  c.hangup = async () => { c.hung = (c.hung || 0) + 1; };
  calls.push(c);
  setImmediate(() => {
    c.status = after;
    c.emit('stateChange', { status: Status.Offering }, { status: after });
  });
  return c;
}

function harness({ after = Status.Active, placeError = '' } = {}) {
  const placed = [];
  const calls = [];
  const manager = new EventEmitter();
  manager.place = async (jid, options) => {
    placed.push({ jid, options });
    if (placeError) throw new Error(placeError);
    return callFor(after, calls);
  };
  const lib = {
    CallStatus: Status,
    entersState: async () => {},
    createVideoPlayer: player('video'),
    createAudioPlayer: player('audio'),
    createVideoResource: () => ({}),
    createAudioResource: () => ({}),
    createUdpDialer: () => () => {},
    createNodeDatachannelDialer: () => () => {},
    createCallManager: () => manager,
  };
  return { placed, calls, manager, loader: async () => lib };
}

function online() {
  const s = { ev: new EventEmitter() };
  s.user = { id: '27899999999:1@s.whatsapp.net' };
  return s;
}

const repliesFor = async (sock, args, extra = {}) => {
  const out = [];
  await cmd.run({
    sock,
    msg: extra.msg || { key: {} },
    jid: extra.jid || '120363000000000000@g.us',
    args,
    reply: async (text) => { out.push(text); },
    prefix: '.',
    isGroup: extra.isGroup !== undefined ? extra.isGroup : true,
    botIds: ['27899999999'],
    config: { ownerNumber: '27800000001' },
  });
  return out;
};

test.afterEach(() => {
  ca.clearAll();
  ca.setLoaderForTests(null);
  made.length = 0;
});

test('place: a video call sends video and sound; a voice call sends the audio', async () => {
  ca.save('video', Buffer.from('v'), { width: 360, height: 800, sound: true });
  ca.save('audio', Buffer.from('a'));
  const h = harness();
  ca.setLoaderForTests(h.loader);

  const s = online();
  await ca.place(s, '2348011110001@s.whatsapp.net', 'video');
  assert.deepStrictEqual(h.placed[0], { jid: '2348011110001@s.whatsapp.net', options: { video: true, fps: 15 } });
  assert.deepStrictEqual(made, ['video', 'audio']);
  assert.strictEqual(h.calls[0].hung, 1);

  made.length = 0;
  const h2 = harness();
  ca.setLoaderForTests(h2.loader);
  await ca.place(online(), '2348011110002@s.whatsapp.net', 'audio');
  assert.deepStrictEqual(h2.placed[0], { jid: '2348011110002@s.whatsapp.net', options: {} });
  assert.deepStrictEqual(made, ['audio']);
  assert.strictEqual(h2.calls[0].hung, 1);
});

test('place: a call that is not answered hangs up and says so, and a missing clip is refused', async () => {
  ca.save('audio', Buffer.from('a'));
  const h = harness({ after: Status.Ended });
  ca.setLoaderForTests(h.loader);
  await assert.rejects(ca.place(online(), '2348011110003@s.whatsapp.net', 'audio'), /not answered/i);
  assert.strictEqual(h.calls[0].hung, 1);
  assert.deepStrictEqual(made, []);

  await assert.rejects(ca.place(online(), '2348011110004@s.whatsapp.net', 'video'), /no saved video clip/);
});

test('".call" as a reply calls the person and uses video when a video clip is saved', async () => {
  ca.save('video', Buffer.from('v'), { width: 360, height: 800, sound: false });
  ca.save('audio', Buffer.from('a'));
  const h = harness();
  ca.setLoaderForTests(h.loader);
  const msg = {
    key: {},
    message: {
      extendedTextMessage: {
        text: '.call',
        contextInfo: { participant: '2348011112222@s.whatsapp.net', quotedMessage: { conversation: 'hi' } },
      },
    },
  };
  const replies = await repliesFor(online(), [], { msg });
  assert.strictEqual(replies.length, 1);
  assert.match(replies[0], /Calling 2348011112222/);
  assert.match(replies[0], /saved video clip/);
  assert.deepStrictEqual(h.placed, [{ jid: '2348011112222@s.whatsapp.net', options: { video: true, fps: 15 } }]);
  assert.deepStrictEqual(made, ['video']);
  assert.strictEqual(h.calls[0].hung, 1);
});

test('".call audio 234..." makes a voice call with the saved audio, even when a video is saved', async () => {
  ca.save('video', Buffer.from('v'), { width: 360, height: 800, sound: false });
  ca.save('audio', Buffer.from('a'));
  const h = harness();
  ca.setLoaderForTests(h.loader);
  const replies = await repliesFor(online(), ['audio', '2348011113333']);
  assert.match(replies[0], /Calling 2348011113333/);
  assert.match(replies[0], /saved voice clip/);
  assert.deepStrictEqual(h.placed, [{ jid: '2348011113333@s.whatsapp.net', options: {} }]);
  assert.deepStrictEqual(made, ['audio']);
  assert.strictEqual(h.calls[0].hung, 1);
});

test('".call" asks who, refuses the bot itself, and says when no clip is saved', async () => {
  const h = harness();
  ca.setLoaderForTests(h.loader);

  const who = await repliesFor(online(), []);
  assert.match(who[0], /Who should I call/);

  ca.save('audio', Buffer.from('a'));
  const self = await repliesFor(online(), ['27800000001']);
  assert.match(self[0], /will not call that number/);

  ca.clearAll();
  const none = await repliesFor(online(), ['2348011114444']);
  assert.match(none[0], /No call clip saved yet/);
  assert.deepStrictEqual(h.placed, []);
});

test('".call" tells the owner when the call fails or is not answered', async () => {
  ca.save('audio', Buffer.from('a'));
  const h = harness({ after: Status.Ended });
  ca.setLoaderForTests(h.loader);
  const declined = await repliesFor(online(), ['2348011115555']);
  assert.strictEqual(declined.length, 2);
  assert.match(declined[0], /Calling 2348011115555/);
  assert.match(declined[1], /did not go through/);
  assert.match(declined[1], /not answered/i);
  assert.strictEqual(h.calls[0].hung, 1);

  const h2 = harness({ placeError: 'No callable devices for the peer' });
  ca.setLoaderForTests(h2.loader);
  const failed = await repliesFor(online(), ['2348011116666']);
  assert.strictEqual(failed.length, 2);
  assert.match(failed[1], /did not go through/);
  assert.match(failed[1], /No callable devices/);
});
