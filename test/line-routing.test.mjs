import test from 'node:test';
import assert from 'node:assert/strict';
import { getMessageContent, replyMessage } from '../src/lib/line.mjs';

test('LINE audio downloads and replies use their respective API hosts', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('audio', {
    headers: { 'content-type': 'audio/mp4' }
  }));

  const audio = await getMessageContent('voice/id', 'test-token');
  await replyMessage('reply-token', [{ type: 'text', text: 'test' }], 'test-token');

  assert.equal(fetch.mock.calls[0].arguments[0], 'https://api-data.line.me/v2/bot/message/voice%2Fid/content');
  assert.equal(fetch.mock.calls[1].arguments[0], 'https://api.line.me/v2/bot/message/reply');
  assert.equal(audio.contentType, 'audio/mp4');
  assert.equal(audio.bytes.toString(), 'audio');
});

test('LINE waits for ready binary and repackages raw AAC-LC as M4A', async (t) => {
  const aacSample = Buffer.from('211004608c1c', 'hex');
  const adtsFrame = Buffer.concat([Buffer.from('fff1508001bffc', 'hex'), aacSample]);
  let requests = 0;
  const fetch = t.mock.method(globalThis, 'fetch', async () => ++requests === 1
    ? new Response(null, { status: 202 })
    : new Response(adtsFrame, { headers: { 'content-type': 'audio/aac' } }));

  const audio = await getMessageContent('voice', 'test-token');
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(audio.contentType, 'audio/mp4');
  assert.equal(audio.bytes.subarray(4, 8).toString(), 'ftyp');
  const mdat = audio.bytes.indexOf('mdat');
  assert.deepEqual(audio.bytes.subarray(mdat + 4, mdat + 4 + aacSample.length), aacSample);
  assert.ok(audio.bytes.includes(Buffer.from('mp4a')));
  assert.ok(audio.bytes.includes(Buffer.from('moov')));
});
