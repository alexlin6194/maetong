import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { verifyLineSignature } from '../src/lib/line.mjs';
import { parseMultipart } from '../src/lib/multipart.mjs';

test('100 句句庫 ID 與錄音檔名皆唯一', () => {
  const phrases = JSON.parse(fs.readFileSync(new URL('../config/phrases.json', import.meta.url), 'utf8'));
  assert.equal(phrases.length, 100);
  assert.equal(new Set(phrases.map(item => item.id)).size, 100);
  assert.equal(new Set(phrases.map(item => item.recording)).size, 100);
  assert.ok(phrases.every(item => item.taigiText && item.labelZh && item.recording.endsWith('.mp3')));
});

test('LINE webhook signature 驗證正確', () => {
  const body = Buffer.from('{"events":[]}');
  const secret = 'test-secret';
  const signature = crypto.createHmac('sha256', secret).update(body).digest('base64');
  assert.equal(verifyLineSignature(body, signature, secret), true);
  assert.equal(verifyLineSignature(body, 'invalid', secret), false);
});

test('multipart 解析音檔', () => {
  const boundary = 'test-boundary';
  const body = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="audio"; filename="voice.webm"\r\nContent-Type: audio/webm\r\n\r\nabc123\r\n--${boundary}--\r\n`);
  const parts = parseMultipart(body, `multipart/form-data; boundary=${boundary}`);
  assert.equal(parts.length, 1);
  assert.equal(parts[0].filename, 'voice.webm');
  assert.equal(parts[0].data.toString(), 'abc123');
});
