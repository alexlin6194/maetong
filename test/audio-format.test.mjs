import test from 'node:test';
import assert from 'node:assert/strict';
import { transcribeAudio } from '../src/lib/openai.mjs';

test('speech upload labels MP3 and MP4 by content and preserves WebM', async (t) => {
  const config = { openaiApiKey: 'test', openaiBaseUrl: 'https://api.openai.com', sttModel: 'test' };
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ text: 'test' }));
  const frames = [
    [Buffer.from('fffbe464', 'hex'), 'message.m4a', 'audio/aac', 'speech.mp3', 'audio/mpeg'],
    [Buffer.from('00000018667479704d344120', 'hex'), 'message.m4a', 'application/octet-stream', 'speech.m4a', 'audio/mp4'],
    [Buffer.from('1a45dfa3', 'hex'), 'speech.webm', 'audio/webm', 'speech.webm', 'audio/webm'],
    [Buffer.from('fff15080', 'hex'), 'speech.aac', 'audio/aac', 'speech.aac', 'audio/aac']
  ];
  for (const [index, [bytes, filename, contentType, expectedName, expectedType]] of frames.entries()) {
    await transcribeAudio({ bytes, filename, contentType }, config);
    const file = fetch.mock.calls[index].arguments[1].body.get('file');
    assert.equal(file.name, expectedName);
    assert.equal(file.type, expectedType);
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
  }
});

test('a Thai-script detection is retried with Indonesian language', async (t) => {
  const languages = [];
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    languages.push(body.get('language'));
    return Response.json({ text: languages.length === 1 ? 'นัก มองงอปะ' : 'Nek, mau ngapain?' });
  });
  const config = { openaiApiKey: 'test', openaiBaseUrl: 'https://api.openai.com', sttModel: 'test' };
  const audio = { bytes: Buffer.from('fffbe464', 'hex') };

  assert.equal(await transcribeAudio(audio, config), 'Nek, mau ngapain?');
  assert.deepEqual(languages, [null, 'id']);
});
