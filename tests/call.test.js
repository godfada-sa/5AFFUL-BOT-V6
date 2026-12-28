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
const player = (type, hook) => () => {
  const p = new EventEmitter();
  p.play = () => {
    made.push(type);
    if (hook) hook(type, p);
    else setImmediate(() => p.emit('idle'));
  };
  p.stop = () => { p.stopped = (p.stopped || 0) + 1; };
  return p;
};

function harness({ after = Status.Active, endReason = { by: 'peer', reason: 'declined' }, placeError = '', onPlay = null } = {}) {
  const placed = [];
  const calls = [];
  const manager = new EventEmitter();
  manager.place = async (jid, options) => {
    placed.push({ jid, options });
    if (placeError) throw new Error(placeError);
    const c = new EventEmitter();
    let state = { status: Status.Offering };
    Object.defineProperty(c, 'state', { get: () => state });
    Object.defineProperty(c, 'status', { get: () => state.status });
    c.set = (next) => {
      const prev = state;
      state = next;
      c.emit('stateChange', prev, state);
    };
    c.subscribe = () => {};
    c.hangup = async () => {
      c.hung = (c.hung || 0) + 1;
      if (state.status !== Status.Ended) c.set({ status: Status.Ended, endReason: { by: 'local' } });
    };
    calls.push(c);
    setImmediate(() => {
      if (after === Status.Ended) c.set({ status: Status.Ended, endReason });
      else c.set({ status: after });
    });
    return c;
  };
  const mkPlayer = (type) => player(type, onPlay ? (t, p) => onPlay(t, p, calls[calls.length - 1]) : null);
  const lib = {
    CallStatus: Status,
    entersState: async () => {},
    createVideoPlayer: mkPlayer('video'),
    createAudioPlayer: mkPlayer('audio'),
    createVideoResource: () => ({}),
    createAudioResource: () => ({}),
    createUdpDialer: () => () => {},
    createNodeDatachannelDialer: () => () => {},
    createCallManager: () => manager,
  };
  return { placed, calls, manager, loader: async () => lib };
}

function online(extra = {}) {
  const s = { ev: new EventEmitter() };
  s.user = { id: '27899999999:1@s.whatsapp.net' };
  return Object.assign(s, extra);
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

test('place: a video call sends video and sound; a voice call sends the audio; both report answered and ended', async () => {
  ca.save('video', Buffer.from('v'), { width: 360, height: 800, sound: true });
  ca.save('audio', Buffer.from('a'));
  const h = harness();
  ca.setLoaderForTests(h.loader);
  const events = [];
  await ca.place(online(), '2348011110001@s.whatsapp.net', 'video', (ev) => { events.push(ev); });
  assert.deepStrictEqual(h.placed[0], { jid: '2348011110001@s.whatsapp.net', options: { video: true, fps: 15 } });
  assert.deepStrictEqual(made, ['video', 'audio']);
  assert.strictEqual(h.calls[0].hung, 1);
  assert.deepStrictEqual(events, [{ type: 'answered' }, { type: 'ended', by: 'local', reason: '', detail: '' }]);

  made.length = 0;
  const h2 = harness();
  ca.setLoaderForTests(h2.loader);
  const ev2 = [];
  await ca.place(online(), '2348011110002@s.whatsapp.net', 'audio', (ev) => { ev2.push(ev); });
  assert.deepStrictEqual(h2.placed[0], { jid: '2348011110002@s.whatsapp.net', options: {} });
  assert.deepStrictEqual(made, ['audio']);
  assert.strictEqual(h2.calls[0].hung, 1);
  assert.deepStrictEqual(ev2, [{ type: 'answered' }, { type: 'ended', by: 'local', reason: '', detail: '' }]);
});

test('place: declined, busy and unanswered calls stop before answering and carry the reason', async () => {
  ca.save('audio', Buffer.from('a'));

  const declined = harness({ after: Status.Ended, endReason: { by: 'peer', reason: 'declined' } });
  ca.setLoaderForTests(declined.loader);
  const events = [];
  await assert.rejects(ca.place(online(), '2348011110003@s.whatsapp.net', 'audio', (ev) => { events.push(ev); }), (err) => err.code === 'declined');
  assert.strictEqual(declined.calls[0].hung, 1);
  assert.deepStrictEqual(made, []);
  assert.deepStrictEqual(events, []);

  const bare = harness({ after: Status.Ended, endReason: { by: 'peer' } });
  ca.setLoaderForTests(bare.loader);
  await assert.rejects(ca.place(online(), '2348011110003@s.whatsapp.net', 'audio'), (err) => err.code === 'declined');

  const busy = harness({ after: Status.Ended, endReason: { by: 'peer', reason: 'busy' } });
  ca.setLoaderForTests(busy.loader);
  await assert.rejects(ca.place(online(), '2348011110003@s.whatsapp.net', 'audio'), (err) => err.code === 'busy');

  const timeout = harness({ after: Status.Ended, endReason: { by: 'peer', reason: 'timeout' } });
  ca.setLoaderForTests(timeout.loader);
  await assert.rejects(ca.place(online(), '2348011110003@s.whatsapp.net', 'audio'), (err) => err.code === 'noanswer');
  assert.strictEqual(timeout.calls[0].hung, 1);

  await assert.rejects(ca.place(online(), '2348011110004@s.whatsapp.net', 'video'), /no saved video clip/);
});

test('place: when the other person hangs up during the clip, it reports that and does not hang up again', async () => {
  ca.save('audio', Buffer.from('a'));
  let call;
  const h = harness({
    onPlay: (_type, _p, c) => {
      call = c;
      setImmediate(() => c.set({ status: Status.Ended, endReason: { by: 'peer', reason: 'terminate' } }));
    },
  });
  ca.setLoaderForTests(h.loader);
  const events = [];
  await ca.place(online(), '2348011110007@s.whatsapp.net', 'audio', (ev) => { events.push(ev); });
  assert.deepStrictEqual(events, [
    { type: 'answered' },
    { type: 'ended', by: 'peer', reason: 'terminate', detail: '' },
  ]);
  assert.strictEqual(call.hung, undefined);
  assert.deepStrictEqual(made, ['audio']);
});

test('".call" as a reply calls the person and tells the owner when they answer and when the call ends', async () => {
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
  assert.strictEqual(replies.length, 3);
  assert.match(replies[0], /Calling 2348011112222/);
  assert.match(replies[0], /when they answer/);
  assert.match(replies[1], /2348011112222 answered/);
  assert.match(replies[1], /saved video clip/);
  assert.match(replies[2], /Call ended/);
  assert.match(replies[2], /I hung up/);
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
  assert.strictEqual(replies.length, 3);
  assert.match(replies[0], /Calling 2348011113333/);
  assert.match(replies[0], /Voice call/);
  assert.match(replies[1], /2348011113333 answered/);
  assert.match(replies[1], /saved voice clip/);
  assert.match(replies[2], /Call ended/);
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

test('".call" says when the person declines, is busy, does not answer, or the call fails', async () => {
  ca.save('audio', Buffer.from('a'));

  const declined = harness({ after: Status.Ended, endReason: { by: 'peer', reason: 'declined' } });
  ca.setLoaderForTests(declined.loader);
  const no = await repliesFor(online(), ['2348011115555']);
  assert.strictEqual(no.length, 2);
  assert.match(no[0], /Calling 2348011115555/);
  assert.match(no[1], /Call declined/);
  assert.match(no[1], /2348011115555 declined the call/);
  assert.strictEqual(declined.calls[0].hung, 1);

  const busy = harness({ after: Status.Ended, endReason: { by: 'peer', reason: 'busy' } });
  ca.setLoaderForTests(busy.loader);
  const onCall = await repliesFor(online(), ['2348011115555']);
  assert.strictEqual(onCall.length, 2);
  assert.match(onCall[1], /Call declined/);
  assert.match(onCall[1], /on another call/);

  const timeout = harness({ after: Status.Ended, endReason: { by: 'peer', reason: 'timeout' } });
  ca.setLoaderForTests(timeout.loader);
  const missed = await repliesFor(online(), ['2348011115555']);
  assert.strictEqual(missed.length, 2);
  assert.match(missed[1], /did not go through/);
  assert.match(missed[1], /not answered/i);

  const failed = harness({ placeError: 'No callable devices for the peer' });
  ca.setLoaderForTests(failed.loader);
  const bad = await repliesFor(online(), ['2348011116666']);
  assert.strictEqual(bad.length, 2);
  assert.match(bad[1], /did not go through/);
  assert.match(bad[1], /No callable devices/);
});

test('".call" says when the other person hangs up before the clip ends', async () => {
  ca.save('audio', Buffer.from('a'));
  const h = harness({
    onPlay: (_type, _p, c) => {
      setImmediate(() => c.set({ status: Status.Ended, endReason: { by: 'peer', reason: 'terminate' } }));
    },
  });
  ca.setLoaderForTests(h.loader);
  const replies = await repliesFor(online(), ['2348011117777']);
  assert.strictEqual(replies.length, 3);
  assert.match(replies[1], /2348011117777 answered/);
  assert.match(replies[2], /Call ended/);
  assert.match(replies[2], /2348011117777 hung up/);
});

test('".call @username" calls the account behind a WhatsApp username', async () => {
  ca.save('audio', Buffer.from('a'));
  const h = harness();
  ca.setLoaderForTests(h.loader);
  const lookups = [];
  const sock = online({
    resolveUsername: async (u) => { lookups.push(u); return u === 'safful_jnr' ? { lid: '555000111222333@lid', username: 'safful_jnr' } : null; },
  });
  const replies = await repliesFor(sock, ['@safful_jnr']);
  assert.deepStrictEqual(lookups, ['safful_jnr']);
  assert.strictEqual(replies.length, 3);
  assert.match(replies[0], /Calling 555000111222333/);
  assert.match(replies[1], /555000111222333 answered/);
  assert.match(replies[2], /Call ended/);
  assert.deepStrictEqual(h.placed, [{ jid: '555000111222333@lid', options: {} }]);
});

test('".call @username" with video and audio picks the kind asked and calls the username', async () => {
  ca.save('video', Buffer.from('v'), { width: 360, height: 800, sound: false });
  ca.save('audio', Buffer.from('a'));
  const h = harness();
  ca.setLoaderForTests(h.loader);
  const sock = online({ resolveUsername: async (u) => (u === 'safful_jnr' ? { lid: '555000111222333@lid', username: 'safful_jnr' } : null) });
  const replies = await repliesFor(sock, ['audio', '@safful_jnr']);
  assert.match(replies[0], /Voice call/);
  assert.deepStrictEqual(h.placed, [{ jid: '555000111222333@lid', options: {} }]);
  assert.deepStrictEqual(made, ['audio']);
});

test('".call @username" says when no account has that username, and when it has a username key', async () => {
  ca.save('audio', Buffer.from('a'));
  const h = harness();
  ca.setLoaderForTests(h.loader);
  const missing = online({ resolveUsername: async () => null });
  const none = await repliesFor(missing, ['@nobody_here']);
  assert.strictEqual(none.length, 1);
  assert.match(none[0], /could not find/);
  assert.deepStrictEqual(h.placed, []);

  const locked = online({ resolveUsername: async (u) => (u === 'locked_one' ? { keyRequired: true } : null) });
  const lockedOut = await repliesFor(locked, ['@locked_one']);
  assert.strictEqual(lockedOut.length, 1);
  assert.match(lockedOut[0], /username key/);
  assert.deepStrictEqual(h.placed, []);
});

test('".call @username" ignores invisible direction marks around the username and finds the exact account', async () => {
  ca.save('audio', Buffer.from('a'));
  const names = require('../whatsapp/names');
  names.learnContacts([{ id: '555000111222333@lid', username: 'safful_jnr' }]);
  const h = harness();
  ca.setLoaderForTests(h.loader);
  const sock = online({ resolveUsername: async () => null });
  const replies = await repliesFor(sock, ['\u2066@safful_jnr\u2069']);
  assert.strictEqual(replies.length, 3);
  assert.match(replies[0], /Calling 555000111222333/);
  assert.match(replies[1], /answered/);
  assert.deepStrictEqual(h.placed, [{ jid: '555000111222333@lid', options: {} }]);
});
