import crypto from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { fetchWithTimeout, upstreamError } from './http.mjs';

function u32(...values) {
  const buffer = Buffer.alloc(values.length * 4);
  values.forEach((value, index) => buffer.writeUInt32BE(value, index * 4));
  return buffer;
}

function box(type, ...parts) {
  return Buffer.concat([u32(8 + parts.reduce((size, part) => size + part.length, 0)), Buffer.from(type), ...parts]);
}

function fullBox(type, flags, ...parts) {
  return box(type, u32(flags), ...parts);
}

function descriptor(tag, ...parts) {
  const size = parts.reduce((length, part) => length + part.length, 0);
  return Buffer.concat([Buffer.from([tag, size]), ...parts]);
}

function wrapAdtsAac(bytes) {
  const isAdts = (offset) => bytes[offset] === 0xff && (bytes[offset + 1] & 0xf6) === 0xf0;
  if (!isAdts(0)) return null;
  const frequencies = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  const profile = (bytes[2] >> 6) + 1;
  const frequencyIndex = (bytes[2] >> 2) & 15;
  const channelConfig = ((bytes[2] & 1) << 2) | (bytes[3] >> 6);
  const rate = frequencies[frequencyIndex];
  if (profile !== 2 || !rate || rate > 65535 || !channelConfig) throw new Error('LINE 音檔使用未支援的 AAC 編碼');

  const samples = [];
  for (let offset = 0; offset < bytes.length;) {
    if (offset + 7 > bytes.length || !isAdts(offset) || (bytes[offset + 6] & 3) ||
        bytes[offset + 2] !== bytes[2] || (bytes[offset + 3] >> 6) !== (bytes[3] >> 6)) {
      throw new Error('LINE AAC 音檔不完整或格式不一致');
    }
    const headerSize = bytes[offset + 1] & 1 ? 7 : 9;
    const frameSize = ((bytes[offset + 3] & 3) << 11) | (bytes[offset + 4] << 3) | (bytes[offset + 5] >> 5);
    if (frameSize <= headerSize || offset + frameSize > bytes.length) throw new Error('LINE AAC 音檔不完整');
    samples.push(bytes.subarray(offset + headerSize, offset + frameSize));
    offset += frameSize;
  }

  const ftyp = box('ftyp', Buffer.from('M4A '), u32(0), Buffer.from('M4A isommp42'));
  const mdat = box('mdat', Buffer.concat(samples));
  const sampleSizes = Buffer.alloc(samples.length * 4);
  samples.forEach((sample, index) => sampleSizes.writeUInt32BE(sample.length, index * 4));
  const duration = samples.length * 1024;
  const matrix = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);
  const asc = Buffer.from([(profile << 3) | (frequencyIndex >> 1), ((frequencyIndex & 1) << 7) | (channelConfig << 3)]);
  const decoder = descriptor(4, Buffer.from([0x40, 0x15, 0, 0, 0]), u32(0, 0), descriptor(5, asc));
  const esds = fullBox('esds', 0, descriptor(3, Buffer.from([0, 1, 0]), decoder, descriptor(6, Buffer.from([2]))));
  const entry = Buffer.alloc(28);
  entry.writeUInt16BE(1, 6);
  entry.writeUInt16BE(channelConfig === 7 ? 8 : channelConfig, 16);
  entry.writeUInt16BE(16, 18);
  entry.writeUInt32BE(rate * 65536, 24);
  const stbl = box('stbl',
    fullBox('stsd', 0, u32(1), box('mp4a', entry, esds)),
    fullBox('stts', 0, u32(1, samples.length, 1024)),
    fullBox('stsc', 0, u32(1, 1, samples.length, 1)),
    fullBox('stsz', 0, u32(0, samples.length), sampleSizes),
    fullBox('stco', 0, u32(1, ftyp.length + 8)));
  const minf = box('minf', fullBox('smhd', 0, u32(0)),
    box('dinf', fullBox('dref', 0, u32(1), fullBox('url ', 1))), stbl);
  const mdia = box('mdia', fullBox('mdhd', 0, u32(0, 0, rate, duration, 0x55c40000)),
    fullBox('hdlr', 0, u32(0), Buffer.from('soun'), Buffer.alloc(13)), minf);
  const trak = box('trak', fullBox('tkhd', 7, u32(0, 0, 1, 0, duration), Buffer.alloc(12),
    u32(0x01000000), matrix, u32(0, 0)), mdia);
  const moov = box('moov', fullBox('mvhd', 0, u32(0, 0, rate, duration, 0x10000, 0x01000000),
    Buffer.alloc(8), matrix, Buffer.alloc(24), u32(2)), trak);
  return Buffer.concat([ftyp, mdat, moov]);
}

export function verifyLineSignature(rawBody, signature, channelSecret) {
  if (!signature || !channelSecret) return false;
  const expected = crypto.createHmac('sha256', channelSecret).update(rawBody).digest('base64');
  const left = Buffer.from(expected);
  const right = Buffer.from(signature);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

async function lineFetch(url, accessToken, options = {}) {
  const response = await fetchWithTimeout(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(options.headers || {})
    }
  }, { timeoutMs: 20000, label: 'LINE' });
  // 202 = 音檔尚未準備好，由呼叫端重試，不算錯誤。
  if (!response.ok && response.status !== 202) throw await upstreamError(response, 'LINE');
  return response;
}

export async function getMessageContent(messageId, accessToken) {
  const url = `https://api-data.line.me/v2/bot/message/${encodeURIComponent(messageId)}/content`;
  let response = await lineFetch(url, accessToken);
  for (const delay of [250, 750, 1500]) {
    if (response.status !== 202) break;
    await response.body?.cancel();
    await wait(delay);
    response = await lineFetch(url, accessToken);
  }
  if (response.status !== 200) throw new Error('LINE 音檔尚未準備好，請再傳一次');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length) throw new Error('LINE 回傳了空白音檔');
  const m4a = wrapAdtsAac(bytes);
  if (m4a) return { bytes: m4a, contentType: 'audio/mp4' };
  return {
    bytes,
    contentType: response.headers.get('content-type') || 'audio/m4a'
  };
}

export async function replyMessage(replyToken, messages, accessToken) {
  await lineFetch('https://api.line.me/v2/bot/message/reply', accessToken, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ replyToken, messages })
  });
}

export async function pushMessage(userId, messages, accessToken) {
  await lineFetch('https://api.line.me/v2/bot/message/push', accessToken, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ to: userId, messages })
  });
}
