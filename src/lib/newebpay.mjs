import crypto from 'node:crypto';
import { fetchWithTimeout } from './http.mjs';

// 藍新金流 NewebPay 信用卡定期定額（MPG period）
// 依據官方《信用卡定期定額技術串接手冊》NDNP-1.0.4（2024/05/15）：
// - 建立委託：測試 https://ccore.newebpay.com/MPG/period
//             正式 https://core.newebpay.com/MPG/period
// - 修改委託狀態 AlterStatus：同網域 /MPG/period/AlterStatus（申請制，
//   需藍新審核通過後才能用，錯誤碼 PER10074）
// - 請求：外層 MerchantID_ + PostData_；PostData_ 為參數 query string
//   以 AES-256-CBC（PKCS7 padding）加密後轉小寫 hex。
// - 回傳（ReturnURL / NotifyURL / AlterStatus 回應）：欄位 Period（或
//   period）為加密字串，解密後是 JSON { Status, Message, Result }。
//   定期定額沒有 MPG 一般交易的 TradeSha/CheckValue，完整性靠解密成功
//   與 MerchantID 比對。

export function toQueryString(params) {
  // 比照 PHP http_build_query（RFC1738）：空白編為 +。
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    search.append(key, String(value));
  }
  return search.toString();
}

// padBlockSize：藍新定期定額用標準 PKCS7（16）；ezPay 發票手冊範例
// 手動補到 32 的倍數，兩者不同，勿混用。
export function aesEncrypt(plainText, hashKey, hashIv, padBlockSize = 16) {
  const key = Buffer.from(hashKey, 'utf8');
  const iv = Buffer.from(hashIv, 'utf8');
  if (key.length !== 32) throw new Error('HashKey 長度必須為 32 bytes');
  if (iv.length !== 16) throw new Error('HashIV 長度必須為 16 bytes');
  let data = Buffer.from(plainText, 'utf8');
  const pad = padBlockSize - (data.length % padBlockSize);
  data = Buffer.concat([data, Buffer.alloc(pad, pad)]);
  const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(data), cipher.final()]).toString('hex');
}

export function aesDecrypt(hexText, hashKey, hashIv) {
  const key = Buffer.from(hashKey, 'utf8');
  const iv = Buffer.from(hashIv, 'utf8');
  if (key.length !== 32) throw new Error('HashKey 長度必須為 32 bytes');
  if (iv.length !== 16) throw new Error('HashIV 長度必須為 16 bytes');
  const decipher = crypto.createDecipheriv('aes-256-cbc', key, iv);
  decipher.setAutoPadding(false);
  const data = Buffer.concat([
    decipher.update(Buffer.from(String(hexText).trim(), 'hex')),
    decipher.final()
  ]);
  const pad = data[data.length - 1];
  if (!pad || pad > 32 || pad > data.length) throw new Error('解密資料 padding 不正確');
  for (let i = data.length - pad; i < data.length; i++) {
    if (data[i] !== pad) throw new Error('解密資料 padding 不正確');
  }
  return data.subarray(0, data.length - pad).toString('utf8');
}

export class PaymentDisabledError extends Error {
  constructor(message) {
    super(message);
    this.code = 'PAYMENT_DISABLED';
    this.statusCode = 503;
  }
}

export function createNewebPay(config = {}) {
  const env = config.env === 'production' ? 'production' : 'test';
  const baseUrl = env === 'production' ? 'https://core.newebpay.com' : 'https://ccore.newebpay.com';
  const { merchantId = '', hashKey = '', hashIv = '' } = config;
  const enabled = Boolean(merchantId && hashKey && hashIv);

  function assertEnabled() {
    if (!enabled) {
      throw new PaymentDisabledError('藍新金流尚未設定（缺商店代號或金鑰），付款功能停用中');
    }
  }

  // 建立定期定額委託的表單參數，前端以 form POST 導向藍新付款頁。
  // PeriodStartType=2：立即執行委託金額授權（首期就扣款）。
  // PeriodTimes=99：手冊上限 99 期，取消訂閱時以 AlterStatus terminate 終止。
  function buildPeriodForm({ merOrderNo, amount, prodDesc, payerEmail, notifyUrl, returnUrl, backUrl, periodPoint }) {
    assertEnabled();
    const params = {
      RespondType: 'JSON',
      TimeStamp: Math.floor(Date.now() / 1000),
      Version: '1.5',
      LangType: 'zh-Tw',
      MerOrderNo: merOrderNo,
      ProdDesc: prodDesc,
      PeriodAmt: amount,
      PeriodType: 'M',
      PeriodPoint: periodPoint,
      PeriodStartType: 2,
      PeriodTimes: 99,
      PayerEmail: payerEmail,
      EmailModify: 1,
      PaymentInfo: 'N',
      OrderInfo: 'N',
      NotifyURL: notifyUrl,
      ReturnURL: returnUrl,
      BackURL: backUrl
    };
    return {
      action: `${baseUrl}/MPG/period`,
      method: 'POST',
      fields: {
        MerchantID_: merchantId,
        PostData_: aesEncrypt(toQueryString(params), hashKey, hashIv)
      }
    };
  }

  // 解析 ReturnURL / NotifyURL / AlterStatus 的加密回傳。
  // body 為已解析的 form 欄位物件（欄位名 Period 或 period）。
  function parsePeriodResult(body = {}) {
    assertEnabled();
    const encrypted = body.Period || body.period;
    if (!encrypted) throw new Error('藍新回傳缺少 Period 欄位');
    const payload = JSON.parse(aesDecrypt(encrypted, hashKey, hashIv));
    const result = payload.Result || {};
    if (result.MerchantID && result.MerchantID !== merchantId) {
      throw new Error('藍新回傳商店代號不符');
    }
    return payload;
  }

  // 修改委託狀態（取消訂閱用 terminate）。此 API 為申請制，
  // 未經藍新審核會回 PER10074。
  async function alterStatus({ merOrderNo, periodNo, alterType = 'terminate' }, fetchFn = fetch) {
    assertEnabled();
    const params = {
      RespondType: 'JSON',
      TimeStamp: Math.floor(Date.now() / 1000),
      Version: '1.0',
      LangType: 'zh-Tw',
      MerOrderNo: merOrderNo,
      PeriodNo: periodNo,
      AlterType: alterType
    };
    const body = toQueryString({
      MerchantID_: merchantId,
      PostData_: aesEncrypt(toQueryString(params), hashKey, hashIv)
    });
    const response = await fetchWithTimeout(`${baseUrl}/MPG/period/AlterStatus`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body
    }, { timeoutMs: 20000, label: '藍新金流', fetchFn });
    const text = await response.text();
    // 回應可能是加密欄位 period=... 的 form，也可能是直接 JSON。
    const form = Object.fromEntries(new URLSearchParams(text));
    if (form.Period || form.period) return parsePeriodResult(form);
    return JSON.parse(text);
  }

  return { enabled, env, baseUrl, merchantId, buildPeriodForm, parsePeriodResult, alterStatus };
}
