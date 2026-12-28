'use strict';
// Anti-call "answer": an incoming call from someone not trusted is answered with the owner's saved video (video
// calls) or saved audio (voice calls), then hung up. The call add-on is a stand-in here, so this checks the bot's
// own logic, not a real WhatsApp call. The add-on itself is only proven on a real phone.
require('./_setup');
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const store = require('../whatsapp/store');
const ca = require('../whatsapp/callanswer');
const guard = require('../whatsapp/adminguard');

const Status = { Active: 'active', Ended: 'ended' };
const made = [];
const player = (type) => () => {
  const p = new EventEmitter();
  p.play = () => { made.push(type); setImmediate(() => p.emit('idle')); };
  p.stop = () => {};
  return p;
};
const lib = {
  CallStatus: Status,
  entersState: async () => {},
  createVideoPlayer: player('video'),
  createAudioPlayer: player('audio'),
  createVideoResource: () => ({}),
  createAudioResource: () => ({}),
};
const sockFor = () => {
  const s = { sent: [], rejected: 0, user: { id: '27899999999:1@s.whatsapp.net' } };
  s.sendMessage = async (to, c) => { s.sent.push(c); };
  s.rejectCall = async () => { s.rejected++; };
  s.updateBlockStatus = async () => {};
  return s;
};
const offerFor = (isVideo, n) => {
  const o = { id: n, from: `${n}@s.whatsapp.net`, caller: `${n}@s.whatsapp.net`, isVideo, isGroup: false, hung: 0, rejected: 0, accepted: null };
  o.reject = async () => { o.rejected++; };
  o.accept = async (opts) => {
    o.accepted = opts;
    const c = new EventEmitter();
    c.subscribe = () => {};
    c.hangup = async () => { o.hung++; };
    return c;
  };
  return o;
};

test('a video call gets the video (with its sound), a voice call the audio; both hang up and nothing is sent', async () => {
  ca.save('video', Buffer.from('v'), { width: 360, height: 800, sound: true });
  ca.save('audio', Buffer.from('a'));
  store.setAnticall('answer');
  for (const [isVideo, n, want] of [[true, '2348011110001', ['video', 'audio']], [false, '2348011110002', ['audio']]]) {
    made.length = 0;
    const s = sockFor();
    const o = offerFor(isVideo, n);
    await ca.onIncoming(s, lib, o);
    assert.deepStrictEqual(made, want);
    assert.deepStrictEqual(o.accepted, isVideo ? { video: true, fps: 15 } : {});
    assert.strictEqual(o.hung, 1);
    assert.strictEqual(s.sent.length, 0);
  }
  store.setAnticall('off');
});

test('with nothing saved for that kind of call, it is rejected with the notice', async () => {
  store.setAnticall('answer');
  ca.remove('video');
  const s = sockFor();
  const o = offerFor(true, '2348011110003');
  await ca.onIncoming(s, lib, o);
  assert.strictEqual(o.rejected, 1);
  assert.strictEqual(o.accepted, null);
  assert.match(s.sent[0].text, /not supported/i);
  store.setAnticall('off');
});

test('a trusted caller (the owner) is left to ring: not answered, not rejected', async () => {
  store.setAnticall('answer');
  ca.save('audio', Buffer.from('a'));
  const s = sockFor();
  const o = offerFor(false, '27800000001'); // the owner number set by _setup
  await ca.onIncoming(s, lib, o);
  assert.strictEqual(o.accepted, null);
  assert.strictEqual(o.rejected, 0);
  assert.strictEqual(s.sent.length, 0);
  store.setAnticall('off');
});

test('if the server cannot answer calls, answer mode still rejects them', async () => {
  store.setAnticall('answer');
  ca.setLoaderForTests(async () => { throw new Error('the call add-on is turned off in this test'); });
  const s = sockFor();
  s.ev = new EventEmitter();
  await ca.attach(s);
  assert.strictEqual(ca.ready(s), false);
  await guard.handleCalls(s, [{ id: 'x', from: '2348011110004@s.whatsapp.net', status: 'offer' }]);
  assert.strictEqual(s.rejected, 1);
  store.setAnticall('off');
});

test('with the add-on ready, adminguard leaves incoming calls to it (no reject)', async () => {
  store.setAnticall('off');
  let built = null;
  ca.setLoaderForTests(async () => ({
    createCallManager: (sock) => { built = sock; return new EventEmitter(); },
    createUdpDialer: () => () => {},
    createNodeDatachannelDialer: () => () => {},
    CallStatus: Status,
    entersState: async () => {},
    createVideoPlayer: player('video'),
    createAudioPlayer: player('audio'),
    createVideoResource: () => ({}),
    createAudioResource: () => ({}),
  }));
  const real = sockFor();
  real.ev = new EventEmitter();
  await ca.attach(real); // anti-call off at connect: nothing is built
  assert.strictEqual(ca.ready(real), false);
  store.setAnticall('answer');
  await ca.attach(real);
  assert.strictEqual(ca.ready(real), true);
  assert.strictEqual(built, real);
  await guard.handleCalls(real, [{ id: 'y', from: '2348011110006@s.whatsapp.net', status: 'offer' }]);
  assert.strictEqual(real.rejected, 0);
  store.setAnticall('off');
});

test('the pickup delay is honoured, and a call that stopped ringing in the wait is left alone', async () => {
  store.setAnticall('answer');
  ca.save('audio', Buffer.from('a'));
  store.setAnticallDelay(1);
  const started = Date.now();
  const o = offerFor(false, '2348011110008');
  await ca.onIncoming(sockFor(), lib, o);
  assert.ok(Date.now() - started >= 950);
  assert.ok(o.accepted);
  const gone = offerFor(false, '2348011110009');
  const s = sockFor();
  await ca.onIncoming(s, lib, gone, () => false); // stopped ringing during the wait
  assert.strictEqual(gone.accepted, null);
  assert.strictEqual(s.sent.length, 0);
  store.setAnticallDelay(0);
  store.setAnticall('off');
});

test('clear forgets the saved clips', () => {
  ca.save('audio', Buffer.from('a'));
  ca.save('video', Buffer.from('v'), { width: 360, height: 800 });
  ca.clearAll();
  assert.strictEqual(ca.has('audio'), false);
  assert.strictEqual(ca.has('video'), false);
});
