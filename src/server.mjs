import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv, getConfig } from './lib/env.mjs';
import { readRequestBody, parseMultipart } from './lib/multipart.mjs';
import { convertSpeech, convertTranscript, convertReverseSpeech } from './lib/converter.mjs';
import { createStore, PLANS } from './lib/subscription.mjs';
import { verifyLineSignature, getMessageContent, replyMessage, pushMessage } from './lib/line.mjs';
import { APP_VERSION } from './lib/version.mjs';
import { createNewebPay } from './lib/newebpay.mjs';
import { createEzPayInvoice } from './lib/ezpay-invoice.mjs';
import { createBilling } from './lib/billing.mjs';
import { createDatabase } from './lib/db.mjs';
import { createAdminHandler, createInstitutionInquiryHandler } from './lib/admin.mjs';
import { fetchWithTimeout } from './lib/http.mjs';
import { cleanupGeneratedAudio } from './lib/tts.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
loadEnv(path.join(rootDir, '.env'));
const config = getConfig();
const mountPath = config.publicBaseUrl ? new URL(config.publicBaseUrl).pathname.replace(/\/$/, '') : '';
const phrases = JSON.parse(fs.readFileSync(path.join(rootDir, 'config', 'phrases.json'), 'utf8'));
const context = { rootDir, config, phrases };
const db = createDatabase();
const store = createStore(rootDir, { db });
const newebpay = createNewebPay({
  env: config.newebpayEnv,
  merchantId: config.newebpayMerchantId,
  hashKey: config.newebpayHashKey,
  hashIv: config.newebpayHashIv
});
const ezpay = createEzPayInvoice({
  env: config.ezpayInvoiceEnv,
  merchantId: config.ezpayInvoiceMerchantId,
  hashKey: config.ezpayInvoiceHashKey,
  hashIv: config.ezpayInvoiceHashIv
});
const billing = createBilling({
  rootDir, store, newebpay, ezpay, publicBaseUrl: config.publicBaseUrl, db,
  // 付款失敗用 LINE push 通知付款人；無 token 時靜默略過（billing 會記錄）。
  notifyPaymentFailure: async order => {
    if (!config.lineAccessToken) throw new Error('LINE access token 未設定');
    await pushMessage(order.userId, [{
      type: 'text',
      text: `台語嘛耶通付款未成功（${order.lastFailure?.message || order.lastFailure?.status || '授權失敗'}）。請確認信用卡狀態，或重新訂閱；需要協助請回覆此訊息。`
    }], config.lineAccessToken);
  }
});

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
    const verify = await fetchWithTimeout(
      `https://api.line.me/oauth2/v2.1/verify?access_token=${encodeURIComponent(token)}`,
      {}, { timeoutMs: 10000, label: 'LINE' }
    ).then(r => (r.ok ? r.json() : null));
    const channelId = (config.liffId || '').split('-')[0];
    if (!verify || verify.client_id !== channelId || !(verify.expires_in > 0)) return null;
    const profile = await fetchWithTimeout('https://api.line.me/v2/profile', {
      headers: { authorization: `Bearer ${token}` }
    }, { timeoutMs: 10000, label: 'LINE' }).then(r => (r.ok ? r.json() : null));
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

const handleAdmin = createAdminHandler({
  store, token: config.adminToken, json, readBody: readRequestBody, rateLimited, db, billing
});
const handleInstitutionInquiry = createInstitutionInquiryHandler({
  store, json, readBody: readRequestBody, rateLimited
});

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
  if (!usage.ok) return json(response, 402, { error: '額度已用完，請訂閱家庭方案或輸入家庭邀請碼', plan: usage });
  const { consumption, ...plan } = usage;
  try {
    if (field('direction') === 'reverse') {
      const lang = ['zh','id','vi','th','en','tl','my','km','ja','ko','ms','hi','ne','si','bn','ur'].includes(field('lang')) ? field('lang') : 'id';
      const result = await convertReverseSpeech(audioInput, lang, context);
      store.recordTranslation(userId, {
        direction: 'reverse', lang, sourceText: result.transcript, translatedText: result.translatedText
      });
      return json(response, 200, { ...result, plan });
    }
    const result = await convertSpeech(audioInput, context);
    store.recordTranslation(userId, {
      direction: 'elder', lang: field('lang') || '', sourceText: result.transcript,
      translatedText: result.taigiText, audioUrl: result.audioUrl
    });
    json(response, 200, { ...result, plan, audioUrl: publicUrl(result.audioUrl), playbackRate: config.ttsSpeed, volumeGainDb: config.ttsVolumeGainDb });
  } catch (error) {
    // 翻譯失敗不扣句：退回剛扣的一句再往上拋。
    store.refund(consumption);
    throw error;
  }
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
  let consumption = null;
  try {
    if (event.message.type === 'audio' || event.message.type === 'text') {
      const usage = store.consume(event.source?.userId);
      consumption = usage.consumption || null;
      if (!usage.ok) {
        await replyMessage(event.replyToken, [{
          type: 'text',
          text: '額度用完了。點下方「開始翻譯」訂閱家庭方案，或綁定家人給的邀請碼，就能繼續使用。'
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

    if (event.source?.userId) {
      store.recordTranslation(event.source.userId, {
        direction: 'elder', lang: '', sourceText: result.transcript,
        translatedText: result.taigiText, audioUrl: result.audioUrl
      });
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
    if (consumption) store.refund(consumption);
    console.error('LINE event failed', error);
    const detail = error.expose ? `\n（${error.message}）` : '';
    await replyMessage(event.replyToken, [{ type: 'text', text: `這擺聽無清楚，麻煩閣講一擺。${detail}` }], config.lineAccessToken).catch(console.error);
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
    // 只回狀態旗標，不回 host/帳號/金鑰等設定內容。
    const dbStatus = db.status ? db.status() : { configured: false, connected: false };
    const dbOk = !dbStatus.configured || dbStatus.connected;
    return json(response, dbOk ? 200 : 503, {
      ok: dbOk,
      degraded: !newebpay.enabled || !ezpay.enabled || !dbOk,
      service: '台語嘛耶通',
      version: APP_VERSION,
      phrases: phrases.length,
      ttsProvider: config.ttsProvider,
      paymentEnabled: newebpay.enabled,
      invoiceEnabled: ezpay.enabled,
      db: {
        configured: Boolean(dbStatus.configured),
        connected: Boolean(dbStatus.connected),
        lastWriteAt: dbStatus.lastWriteAt || null,
        hasWriteError: Boolean(dbStatus.lastWriteError)
      }
    });
  }
  if (request.method === 'GET' && url.pathname === '/api/config') {
    return json(response, 200, { liffId: config.liffId, lineOfficialAccountId: config.lineOfficialAccountId, maxAudioBytes: config.maxAudioBytes, playbackRate: config.ttsSpeed, volumeGainDb: config.ttsVolumeGainDb, paymentEnabled: newebpay.enabled, plans: PLANS, version: APP_VERSION });
  }
  // 藍新回呼不帶 LIFF token，靠 AES 解密成功 + 商店代號比對驗證來源。
  if (request.method === 'GET' && url.pathname === '/api/payment/return') {
    response.writeHead(303, { location: `${mountPath}/` });
    return response.end();
  }
  if (request.method === 'GET' && url.pathname === '/api/payment/notify') {
    response.writeHead(200, { 'content-type': 'text/plain' });
    return response.end('OK');
  }
  if (request.method === 'POST' && ['/api/payment/notify', '/api/payment/return'].includes(url.pathname)) {
    const rawBody = await readRequestBody(request, 65536);
    let fields;
    if ((request.headers['content-type'] || '').includes('multipart/form-data')) {
      fields = Object.fromEntries(parseMultipart(rawBody, request.headers['content-type'])
        .map(part => [part.name, part.data.toString('utf8')]));
    } else {
      fields = Object.fromEntries(new URLSearchParams(rawBody.toString('utf8')));
    }
    try {
      const payload = newebpay.parsePeriodResult(fields);
      await billing.handlePeriodPayload(payload);
    } catch (error) {
      console.error('NewebPay callback failed', error.message);
      if (url.pathname === '/api/payment/notify') {
        return json(response, 400, { error: '回傳驗證失敗' });
      }
    }
    if (url.pathname === '/api/payment/return') {
      response.writeHead(303, { location: `${mountPath}/` });
      return response.end();
    }
    response.writeHead(200, { 'content-type': 'text/plain' });
    return response.end('OK');
  }
  // 管理後台：頁面不需 LINE 登入，API 以管理人員 session 或
  // ADMIN_TOKEN 認證；兩者皆未設定時後台完全停用（404）。
  if (request.method === 'GET' && ['/admin', '/admin.html'].includes(url.pathname)) {
    if (!config.adminToken && !store.adminHasUsers()) return json(response, 404, { error: '找不到檔案' });
    return serveFile(request, response, path.join(rootDir, 'public'), 'admin.html');
  }
  if (await handleAdmin(request, response, url)) return;
  // 機構洽詢公開送出，不需 LINE 登入（須在下方 LINE 身分驗證之前）。
  if (await handleInstitutionInquiry(request, response, url)) return;
  if (url.pathname.startsWith('/api/') && url.pathname !== '/api/config' && url.pathname !== '/api/convert') {
    const userId = await verifiedUserId(request);
    if (!userId) return json(response, 401, { error: '請在 LINE 裡開啟台語嘛耶通再使用' });
    if (request.method === 'GET' && url.pathname === '/api/plan') return json(response, 200, store.status(userId));
    if (request.method === 'GET' && url.pathname === '/api/members') return json(response, 200, { ok: true, members: store.members(userId) });
    if (request.method === 'GET' && url.pathname === '/api/history') {
      return json(response, 200, { ok: true, history: store.history(userId) });
    }
    if (url.pathname === '/api/favorites' && ['GET', 'POST', 'DELETE'].includes(request.method)) {
      if (request.method === 'GET') {
        const r = store.listFavorites(userId);
        return json(response, r.ok ? 200 : (r.status || 400), r);
      }
      const body = await readRequestBody(request, 65536);
      const data = JSON.parse(body.toString('utf8') || '{}');
      const r = request.method === 'POST' ? store.addFavorite(userId, data) : store.deleteFavorite(userId, data.id);
      return json(response, r.ok ? 200 : (r.status || 400), r);
    }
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
    if (request.method === 'POST' && url.pathname === '/api/subscribe') {
      if (rateLimited(request, 'subscribe', 20, 60 * 60 * 1000)) {
        return json(response, 429, { error: '嘗試太多次，請稍後再試' });
      }
      if (!config.publicBaseUrl) {
        return json(response, 503, { error: '伺服器未設定 PUBLIC_BASE_URL，付款功能停用中' });
      }
      const body = await readRequestBody(request, 65536);
      const data = JSON.parse(body.toString('utf8') || '{}');
      try {
        const r = billing.createOrder(userId, data);
        return json(response, r.ok ? 200 : 400, r);
      } catch (error) {
        console.error('subscribe failed', error);
        return json(response, error.statusCode || 500, {
          error: error.expose || error.statusCode < 500 ? error.message : '建立訂閱失敗，請稍後再試'
        });
      }
    }
    if (request.method === 'POST' && url.pathname === '/api/subscription/cancel') {
      try {
        const r = await billing.cancelSubscription(userId);
        return json(response, r.ok ? 200 : 400, r);
      } catch (error) {
        console.error('cancel subscription failed', error);
        return json(response, error.statusCode || 502, {
          error: error.expose || error.statusCode < 500 ? error.message : '取消訂閱失敗，請稍後再試'
        });
      }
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

// 安全標頭：CSP 允許 LIFF SDK、QRCode CDN、後台 inline script/style
// 與藍新付款表單導向，不允許其他外部 script/object。
const SECURITY_HEADERS = {
  'content-security-policy': [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://static.line-scdn.net https://cdnjs.cloudflare.com",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob:",
    "connect-src 'self' https://api.line.me https://*.line.me https://*.line-scdn.net",
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self' https://core.newebpay.com https://ccore.newebpay.com"
  ].join('; '),
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), geolocation=(), microphone=(self)'
};

const server = http.createServer((request, response) => {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    response.setHeader(name, value);
  }
  route(request, response).catch(error => {
    console.error(error);
    if (!response.headersSent) {
      const status = error.statusCode || 500;
      json(response, status, {
        error: error.expose || status < 500 ? error.message : '伺服器錯誤，請稍後再試'
      });
    } else response.end();
  });
});

// DB 啟用時先載入快照（或將 JSON 匯入 DB）再開始接請求；
// 未啟用或 DB 連不上時 init() 會退回 JSON，不阻擋啟動。
await Promise.all([store.init(), billing.init()]);

// pending 發票自動重試（ezPay 合約啟用後自動補開，不必人工盯）。
billing.startInvoiceRetryScheduler({ intervalMs: config.invoiceRetryIntervalMs });

// 產生音檔到期清理：啟動時與每日跑一次，跳過仍被紀錄/收藏引用的檔案。
const cleanGeneratedAudio = () => {
  try {
    const removed = cleanupGeneratedAudio(rootDir, {
      maxAgeMs: config.generatedAudioTtlDays * 24 * 60 * 60 * 1000,
      keep: store.referencedAudioFiles()
    });
    if (removed) console.log(`[audio] 清理過期產生音檔 ${removed} 個`);
  } catch (error) {
    console.error('[audio] 清理產生音檔失敗：', error.message);
  }
};
cleanGeneratedAudio();
setInterval(cleanGeneratedAudio, 24 * 60 * 60 * 1000).unref?.();

server.listen(config.port, () => {
  console.log(`台語嘛耶通：http://localhost:${config.port}`);
});
