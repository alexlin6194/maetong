import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv, getConfig } from './lib/env.mjs';
import { readRequestBody, parseMultipart } from './lib/multipart.mjs';
import { convertSpeech, convertTranscript } from './lib/converter.mjs';
import { verifyLineSignature, getMessageContent, replyMessage } from './lib/line.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
loadEnv(path.join(rootDir, '.env'));
const config = getConfig();
const mountPath = config.publicBaseUrl ? new URL(config.publicBaseUrl).pathname.replace(/\/$/, '') : '';
const phrases = JSON.parse(fs.readFileSync(path.join(rootDir, 'config', 'phrases.json'), 'utf8'));
const context = { rootDir, config, phrases };

const mimeTypes = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.svg': 'image/svg+xml'
};

function json(response, status, payload) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  response.end(JSON.stringify(payload));
}

function serveFile(response, baseDir, relativePath, cache = false) {
  const clean = relativePath.replace(/^[/\\]+/, '');
  const base = path.resolve(baseDir);
  const file = path.resolve(base, clean);
  if (!(file === base || file.startsWith(`${base}${path.sep}`)) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    json(response, 404, { error: '找不到檔案' });
    return;
  }
  response.writeHead(200, {
    'content-type': mimeTypes[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'cache-control': cache ? 'public, max-age=86400' : 'no-store'
  });
  fs.createReadStream(file).pipe(response);
}

function publicUrl(relativeUrl) {
  return config.publicBaseUrl ? `${config.publicBaseUrl}${relativeUrl}` : relativeUrl;
}

async function handleConvert(request, response) {
  const body = await readRequestBody(request, config.maxAudioBytes + 1024 * 1024);
  const parts = parseMultipart(body, request.headers['content-type']);
  const audio = parts.find(part => part.name === 'audio');
  if (!audio) return json(response, 400, { error: '沒有收到音檔' });
  const result = await convertSpeech({
    bytes: audio.data,
    filename: audio.filename || 'speech.webm',
    contentType: audio.contentType || 'audio/webm'
  }, context);
  json(response, 200, { ...result, audioUrl: publicUrl(result.audioUrl), playbackRate: config.ttsSpeed, volumeGainDb: config.ttsVolumeGainDb });
}

async function processLineEvent(event) {
  if (event.type !== 'message' || !event.replyToken) return;
  try {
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
      text: `台語：${result.taigiText}\n\n意思：${result.mandarinBackTranslation}${note}`
    }];
    const absoluteAudioUrl = publicUrl(result.audioUrl);
    if (absoluteAudioUrl.startsWith('https://')) {
      messages.push({ type: 'audio', originalContentUrl: absoluteAudioUrl, duration: 10000 });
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
    return serveFile(response, path.join(rootDir, 'data', 'generated'), url.pathname.slice('/media/'.length), true);
  }
  if (request.method === 'GET' && url.pathname.startsWith('/recordings/')) {
    return serveFile(response, path.join(rootDir, 'public', 'recordings'), url.pathname.slice('/recordings/'.length), true);
  }
  if (request.method === 'GET') {
    const target = url.pathname === '/' ? 'index.html' : url.pathname;
    return serveFile(response, path.join(rootDir, 'public'), target);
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
