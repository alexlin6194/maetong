import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv, getConfig } from './lib/env.mjs';
import { readRequestBody, parseMultipart } from './lib/multipart.mjs';
import { convertSpeech, convertTranscript, convertReverseSpeech } from './lib/converter.mjs';
import { createStore } from './lib/subscription.mjs';
import { verifyLineSignature, getMessageContent, replyMessage } from './lib/line.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
loadEnv(path.join(rootDir, '.env'));
const config = getConfig();
const mountPath = config.publicBaseUrl ? new URL(config.publicBaseUrl).pathname.replace(/\/$/, '') : '';
const phrases = JSON.parse(fs.readFileSync(path.join(rootDir, 'config', 'phrases.json'), 'utf8'));
const context = { rootDir, config, phrases };
const store = createStore(rootDir);

const mimeTypes = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.svg': 'image/svg+xml'
};

function json(response, status, payload) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify(payload));
}

function serveFile(request, response, baseDir, relativePath, cache = false) {
  const clean = relativePath.replace(/^[/\\]+/, '');
  const base = path.resolve(baseDir);
  const file = path.resolve(base, clean);
  if (!(file === base || file.startsWith(`${base}${path.sep}`)) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    json(response, 404, { error: '找不到檔案' });
    return;
  }
  const size = fs.statSync(file).size;
  const headers = {
    'content-type': mimeTypes[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'cache-control': cache ? 'public, max-age=86400' : 'no-store',
    'accept-ranges': 'bytes'
  };
  // LINE's audio player needs Content-Length / Range support; without them
  // it may not detect the end of the clip and loop it.
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range || '');
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    let end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end || start >= size) {
      response.writeHead(416, { 'content-range': `bytes */${size}` });
      response.end();
      return;
    }
    response.writeHead(206, {
      ...headers,
      'content-range': `bytes ${start}-${end}/${size}`,
      'content-length': end - start + 1
    });
    fs.createReadStream(file, { start, end }).pipe(response);
    return;
  }
  response.writeHead(200, { ...headers, 'content-length': size });
  fs.createReadStream(file).pipe(response);
}

function publicUrl(relativeUrl) {
  return config.publicBaseUrl ? `${config.publicBaseUrl}${relativeUrl}` : relativeUrl;
}


// --- LINE identity -------------------------------------------------------
// The browser used to send a bare userId, which anyone can forge to spend
// someone else's quota or manage their family plan. Verify the LIFF access
// token with LINE instead and trust only the userId LINE returns.
const tokenCache = new Map(); // sha256(token) -> { userId, until }
async function verifiedUserId(request) {
  const match = /^Bearer\s+(.+)$/i.exec(request.headers.authorization || '');
  if (!match) return null;
  const token = match[1].trim();
  const key = crypto.createHash('sha256').update(token).digest('hex');
  const cached = tokenCache.get(key);
  if (cached && cached.until > Date.now()) return cached.userId;
  try {
    const verify = await fetch(
      `https://api.line.me/oauth2/v2.1/verify?access_token=${encodeURIComponent(token)}`
    ).then(r => (r.ok ? r.json() : null));
    const channelId = (config.liffId || '').split('-')[0];
    if (!verify || verify.client_id !== channelId || !(verify.expires_in > 0)) return null;
    const profile = await fetch('https://api.line.me/v2/profile', {
      headers: { authorization: `Bearer ${token}` }
    }).then(r => (r.ok ? r.json() : null));
    if (!profile?.userId) return null;
    // The page polls plan/members every few seconds; cache briefly so we do
    // not call LINE twice per poll.
    tokenCache.set(key, { userId: profile.userId, until: Date.now() + 5 * 60 * 1000 });
    if (tokenCache.size > 500) tokenCache.clear();
    return profile.userId;
  } catch {
    return null;
  }
}

// Simple per-IP backstop for the endpoints that spend money or guess codes.
const rateBuckets = new Map();
function rateLimited(request, bucket, limit, windowMs) {
  const ip = request.headers['x-forwarded-for']?.split(',')[0]?.trim() || request.socket.remoteAddress || 'unknown';
  const key = `${bucket}:${ip}`;
  const now = Date.now();
  const hits = (rateBuckets.get(key) || []).filter(t => now - t < windowMs);
  hits.push(now);
  rateBuckets.set(key, hits);
  if (rateBuckets.size > 2000) rateBuckets.clear();
  return hits.length > limit;
}

async function handleConvert(request, response) {
  const body = await readRequestBody(request, config.maxAudioBytes + 1024 * 1024);
  const parts = parseMultipart(body, request.headers['content-type']);
  const audio = parts.find(part => part.name === 'audio');
  if (!audio) return json(response, 400, { error: '沒有收到音檔' });
  const field = name => parts.find(part => part.name === name)?.data.toString('utf8').trim();
  const audioInput = {
    bytes: audio.data,
    filename: audio.filename || 'speech.webm',
    contentType: audio.contentType || 'audio/webm'
  };
  const userId = await verifiedUserId(request);
  if (!userId) return json(response, 401, { error: '請在 LINE 裡開啟台語嘛耶通再使用' });
  if (rateLimited(request, 'convert', 120, 60 * 60 * 1000)) {
    return json(response, 429, { error: '使用太頻繁，請稍後再試' });
  }
  const usage = store.consume(userId);
  if (!usage.ok) return json(response, 402, { error: '本月免費額度已用完，請輸入家庭邀請碼', plan: usage });
  if (field('direction') === 'reverse') {
    const lang = ['zh','id','vi','th','en','tl','my','km','ja','ko','ms','hi','ne','si','bn','ur'].includes(field('lang')) ? field('lang') : 'id';
    return json(response, 200, { ...(await convertReverseSpeech(audioInput, lang, context)), plan: usage });
  }
  const result = await convertSpeech(audioInput, context);
  json(response, 200, { ...result, plan: usage, audioUrl: publicUrl(result.audioUrl), playbackRate: config.ttsSpeed, volumeGainDb: config.ttsVolumeGainDb });
}

const seenLineEvents = new Set();

async function processLineEvent(event) {
  if (event.type !== 'message' || !event.replyToken) return;
  // LINE may redeliver webhook events; never reply twice to the same event,
  // or the user receives (and auto-plays) the same audio repeatedly.
  const eventKey = event.webhookEventId || event.message?.id;
  if (eventKey) {
    if (seenLineEvents.has(eventKey)) return;
    seenLineEvents.add(eventKey);
    if (seenLineEvents.size > 1000) seenLineEvents.clear();
  }
  try {
    if (event.message.type === 'audio' || event.message.type === 'text') {
      const usage = store.consume(event.source?.userId);
      if (!usage.ok) {
        await replyMessage(event.replyToken, [{
          type: 'text',
          text: '這個月免費額度用完了。點下方「開始翻譯」綁定家庭方案，就能繼續使用。'
        }], config.lineAccessToken);
        return;
      }
    }
    let result;
    if (event.message.type === 'audio') {
      const audio = await getMessageContent(event.message.id, config.lineAccessToken);
      result = await convertSpeech({ ...audio, filename: `${event.message.id}.m4a` }, context);
    } else if (event.message.type === 'text') {
      result = await convertTranscript(event.message.text, context);
    } else {
      await replyMessage(event.replyToken, [{ type: 'text', text: '請傳語音或文字給我，我會改寫成長輩聽得懂的台語。' }], config.lineAccessToken);
      return;
    }

    const note = result.safetyNote ? `\n\n⚠️ ${result.safetyNote}` : '';
    const messages = [{
      type: 'text',
      text: `我聽到：${result.transcript}\n\n台語：${result.taigiText}\n\n意思：${result.mandarinBackTranslation}${note}`
    }];
    const absoluteAudioUrl = publicUrl(result.audioUrl);
    if (absoluteAudioUrl.startsWith('https://')) {
      // Truthful duration matters: LINE loops a short clip to fill an
      // overstated duration, which sounds like echo / endless repeat.
      messages.push({ type: 'audio', originalContentUrl: absoluteAudioUrl, duration: result.durationMs || 3000 });
    }
    await replyMessage(event.replyToken, messages, config.lineAccessToken);
  } catch (error) {
    console.error('LINE event failed', error);
    await replyMessage(event.replyToken, [{ type: 'text', text: `這擺聽無清楚，麻煩閣講一擺。\n（${error.message}）` }], config.lineAccessToken).catch(console.error);
  }
}

async function route(request, response) {
  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  if (mountPath && url.pathname === mountPath && request.method === 'GET') {
    response.writeHead(308, { location: `${mountPath}/${url.search}` });
    response.end();
    return;
  }
  if (mountPath && url.pathname.startsWith(`${mountPath}/`)) {
    url.pathname = url.pathname.slice(mountPath.length);
  }
  if (request.method === 'GET' && url.pathname === '/health') {
    return json(response, 200, { ok: true, service: '台語嘛耶通', phrases: phrases.length, ttsProvider: config.ttsProvider });
  }
  if (request.method === 'GET' && url.pathname === '/api/config') {
    return json(response, 200, { liffId: config.liffId, lineOfficialAccountId: config.lineOfficialAccountId, maxAudioBytes: config.maxAudioBytes, playbackRate: config.ttsSpeed, volumeGainDb: config.ttsVolumeGainDb });
  }
  if (url.pathname.startsWith('/api/') && url.pathname !== '/api/config' && url.pathname !== '/api/convert') {
    const userId = await verifiedUserId(request);
    if (!userId) return json(response, 401, { error: '請在 LINE 裡開啟台語嘛耶通再使用' });
    if (request.method === 'GET' && url.pathname === '/api/plan') return json(response, 200, store.status(userId));
    if (request.method === 'GET' && url.pathname === '/api/members') return json(response, 200, { ok: true, members: store.members(userId) });
    if (request.method === 'POST' && ['/api/invite', '/api/unbind', '/api/redeem'].includes(url.pathname)) {
      if (url.pathname === '/api/redeem' && rateLimited(request, 'redeem', 20, 60 * 60 * 1000)) {
        return json(response, 429, { error: '嘗試太多次，請稍後再試' });
      }
      const body = await readRequestBody(request, 65536);
      const data = JSON.parse(body.toString('utf8') || '{}');
      const r = url.pathname === '/api/invite' ? store.createInvite(userId)
        : url.pathname === '/api/unbind' ? store.unbind(userId, data.memberId)
        : store.redeem(userId, data.code);
      return json(response, r.ok ? 200 : 400, r);
    }
    return json(response, 404, { error: '找不到路由' });
  }
  if (request.method === 'POST' && url.pathname === '/api/convert') return handleConvert(request, response);
  if (request.method === 'POST' && url.pathname === '/webhook') {
    const rawBody = await readRequestBody(request, 2 * 1024 * 1024);
    if (!verifyLineSignature(rawBody, request.headers['x-line-signature'], config.lineChannelSecret)) {
      return json(response, 401, { error: 'LINE signature 驗證失敗' });
    }
    const payload = JSON.parse(rawBody.toString('utf8'));
    response.writeHead(200); response.end('OK');
    Promise.allSettled((payload.events || []).map(processLineEvent)).catch(console.error);
    return;
  }
  if (request.method === 'GET' && url.pathname.startsWith('/media/')) {
    return serveFile(request, response, path.join(rootDir, 'data', 'generated'), url.pathname.slice('/media/'.length), true);
  }
  if (request.method === 'GET' && url.pathname.startsWith('/recordings/')) {
    return serveFile(request, response, path.join(rootDir, 'public', 'recordings'), url.pathname.slice('/recordings/'.length), true);
  }
  if (request.method === 'GET') {
    const target = url.pathname === '/' ? 'index.html' : url.pathname;
    return serveFile(request, response, path.join(rootDir, 'public'), target);
  }
  json(response, 404, { error: '找不到路由' });
}

const server = http.createServer((request, response) => {
  route(request, response).catch(error => {
    console.error(error);
    if (!response.headersSent) json(response, error.statusCode || 500, { error: error.message || '伺服器錯誤' });
    else response.end();
  });
});

server.listen(config.port, () => {
  console.log(`台語嘛耶通：http://localhost:${config.port}`);
});
