import test from 'node:test';
import assert from 'node:assert/strict';
import { synthesize } from '../src/lib/tts.mjs';

test('VoAI Mosa requests Taiwanese MP3 and returns the audio bytes', async (t) => {
  const audio = Buffer.from([0x49, 0x44, 0x33]);
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(audio, {
    headers: { 'content-type': 'audio/mpeg' }
  }));
  const config = { ttsProvider: 'voai', voaiEndpoint: 'https://connect.voai.ai/TTS/Speech', voaiApiKey: 'test', ttsSpeed: 0.82 };

  assert.deepEqual(await synthesize('阿媽，食飯矣。', config), audio);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, config.voaiEndpoint);
  assert.equal(options.headers['x-api-key'], 'test');
  assert.equal(options.headers['x-output-format'], 'mp3');
  assert.deepEqual(JSON.parse(options.body), {
    version: 'Mosa', language: 'nan-TW', text: '阿媽，食飯矣。', speaker: '佑希', style: '預設', speed: 0.82
  });

  await assert.rejects(synthesize('阿媽，食飯矣。', { ...config, voaiApiKey: '' }), /VOAI_API_KEY/);
  assert.equal(fetch.mock.callCount(), 1);
});

test('the Grandma meal announcement is synthesized with its Tai-lo reading', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('audio', {
    headers: { 'content-type': 'audio/mpeg' }
  }));
  const config = { ttsProvider: 'voai', voaiEndpoint: 'https://connect.voai.ai/TTS/Speech', voaiApiKey: 'test', ttsVoice: '語安', ttsSpeed: 0.75 };
  await synthesize('阿媽，食飯矣喔。', config);
  const body = JSON.parse(fetch.mock.calls[0].arguments[1].body);
  assert.equal(body.text, 'A-má, tsia̍h-pn̄g--ah.');
  assert.equal(body.speaker, '語安');
  assert.equal(body.speed, 0.75);
});
