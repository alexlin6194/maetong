import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { mp3DurationMs } from './mp3-duration.mjs';

async function requireAudio(response, label) {
  if (!response.ok) throw new Error(`${label} ${response.status}: ${await response.text()}`);
  return Buffer.from(await response.arrayBuffer());
}

async function sealTts(text, config) {
  const response = await fetch(`${config.ttsBaseUrl}/audio/speech`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(config.ttsApiKey ? { Authorization: `Bearer ${config.ttsApiKey}` } : {})
    },
    body: JSON.stringify({
      model: config.ttsModel,
      input: text,
      voice: config.ttsVoice || 'default',
      speed: config.ttsSpeed,
      response_format: 'mp3'
    })
  });
  return requireAudio(response, 'Seal-TTS');
}

async function voaiTts(text, config) {
  if (!config.voaiApiKey) throw new Error('尚未設定 VOAI_API_KEY');
  const spokenText = text === '阿媽，食飯矣喔。' ? 'A-má, tsia̍h-pn̄g--ah.' : text;
  const response = await fetch(config.voaiEndpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': config.voaiApiKey,
      'x-output-format': 'mp3'
    },
    body: JSON.stringify({
      version: 'Mosa',
      language: 'nan-TW',
      text: spokenText,
      speaker: config.ttsVoice || '佑希',
      style: '預設',
      speed: config.ttsSpeed
    })
  });
  const bytes = await requireAudio(response, 'VoAI');
  if (!response.headers.get('content-type')?.toLowerCase().startsWith('audio/mpeg') || !bytes.length) {
    throw new Error('VoAI 未回傳可播放的 MP3 音檔');
  }
  return bytes;
}

async function customTts(text, config) {
  if (!config.customTtsEndpoint) throw new Error('尚未設定 CUSTOM_TTS_ENDPOINT');
  const response = await fetch(config.customTtsEndpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(config.customTtsApiKey ? { Authorization: `Bearer ${config.customTtsApiKey}` } : {})
    },
    body: JSON.stringify({ model: config.ttsModel, input: text, voice: config.ttsVoice, speed: config.ttsSpeed, response_format: 'mp3' })
  });
  return requireAudio(response, 'Custom TTS');
}

export async function synthesize(text, config) {
  if (config.ttsProvider === 'voai') return voaiTts(text, config);
  if (config.ttsProvider === 'custom') return customTts(text, config);
  return sealTts(text, config);
}

export async function resolveAudio({ rewrite, phrases, config, rootDir }) {
  const phrase = rewrite.phraseId ? phrases.find(p => p.id === rewrite.phraseId) : null;
  if (phrase) {
    const recordingPath = path.join(rootDir, 'public', phrase.recording.replace(/^\//, ''));
    if (fs.existsSync(recordingPath)) {
      const durationMs = mp3DurationMs(fs.readFileSync(recordingPath));
      return { audioUrl: phrase.recording, source: 'human', phraseId: phrase.id, durationMs };
    }
  }

  const bytes = await synthesize(rewrite.taigiText, config);
  const filename = `${Date.now()}-${crypto.randomUUID()}.mp3`;
  fs.writeFileSync(path.join(rootDir, 'data', 'generated', filename), bytes);
  return { audioUrl: `/media/${filename}`, source: 'tts', phraseId: phrase?.id || null, durationMs: mp3DurationMs(bytes) };
}
