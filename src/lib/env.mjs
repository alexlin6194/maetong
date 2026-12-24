import fs from 'node:fs';
import path from 'node:path';

export function loadEnv(file = path.resolve('.env')) {
  if (!fs.existsSync(file)) return;
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator < 1) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

export function getConfig() {
  return {
    port: Number(process.env.PORT || 3000),
    publicBaseUrl: (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, ''),
    lineChannelSecret: process.env.LINE_CHANNEL_SECRET || '',
    lineAccessToken: process.env.LINE_CHANNEL_ACCESS_TOKEN || '',
    liffId: process.env.LIFF_ID || '',
    lineOfficialAccountId: process.env.LINE_OFFICIAL_ACCOUNT_ID || '@maetong',
    openaiApiKey: process.env.OPENAI_API_KEY || '',
    openaiBaseUrl: (process.env.OPENAI_BASE_URL || 'https://api.openai.com').replace(/\/$/, ''),
    sttModel: process.env.STT_MODEL || 'gpt-4o-mini-transcribe',
    llmModel: process.env.LLM_MODEL || 'gpt-4o',
    ttsProvider: process.env.TTS_PROVIDER || 'seal',
    ttsBaseUrl: (process.env.TTS_BASE_URL || 'https://ttls.markkulab.net/api/v1/openai').replace(/\/$/, ''),
    ttsApiKey: process.env.TTS_API_KEY || '',
    ttsModel: process.env.TTS_MODEL || 'seal-tts',
    ttsVoice: process.env.TTS_VOICE || '',
    ttsSpeed: Number(process.env.TTS_SPEED || 0.82),
    ttsVolumeGainDb: Number(process.env.TTS_VOLUME_GAIN_DB || 4),
    voaiEndpoint: process.env.VOAI_ENDPOINT || 'https://connect.voai.ai/TTS/Speech',
    voaiApiKey: process.env.VOAI_API_KEY || '',
    customTtsEndpoint: process.env.CUSTOM_TTS_ENDPOINT || '',
    customTtsApiKey: process.env.CUSTOM_TTS_API_KEY || '',
    maxAudioBytes: Number(process.env.MAX_AUDIO_BYTES || 15 * 1024 * 1024),
    // 藍新金流定期定額（未設定商店代號/金鑰時付款功能自動停用）
    newebpayEnv: (process.env.MAETONG_NEWEBPAY_ENV || process.env.NEWEBPAY_ENV) === 'production' ? 'production' : 'test',
    newebpayMerchantId: (process.env.MAETONG_NEWEBPAY_MERCHANT_ID || process.env.NEWEBPAY_MERCHANT_ID) || '',
    newebpayHashKey: (process.env.MAETONG_NEWEBPAY_HASH_KEY || process.env.NEWEBPAY_HASH_KEY) || '',
    newebpayHashIv: (process.env.MAETONG_NEWEBPAY_HASH_IV || process.env.NEWEBPAY_HASH_IV) || '',
    // ezPay 電子發票（商店代號/金鑰與藍新金流分開，未設定時開票停用）
    ezpayInvoiceEnv: process.env.EZPAY_INVOICE_ENV === 'production' ? 'production' : 'test',
    ezpayInvoiceMerchantId: process.env.EZPAY_INVOICE_MERCHANT_ID || '',
    ezpayInvoiceHashKey: process.env.EZPAY_INVOICE_HASH_KEY || '',
    ezpayInvoiceHashIv: process.env.EZPAY_INVOICE_HASH_IV || '',
    // 管理後台最高權限/bootstrap token（未設定且無管理人員時後台停用）
    adminToken: process.env.ADMIN_TOKEN || '',
    // pending 發票自動重試間隔（毫秒；0 停用，預設 6 小時）
    invoiceRetryIntervalMs: process.env.INVOICE_RETRY_INTERVAL_MS === undefined
      ? 6 * 60 * 60 * 1000 : Number(process.env.INVOICE_RETRY_INTERVAL_MS),
    // 未被紀錄/收藏引用的產生音檔保留天數（預設 7 天）
    generatedAudioTtlDays: Number(process.env.GENERATED_AUDIO_TTL_DAYS || 7)
  };
}
