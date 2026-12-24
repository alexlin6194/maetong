import crypto from 'node:crypto';
import { aesEncrypt, toQueryString, PaymentDisabledError } from './newebpay.mjs';
import { fetchWithTimeout } from './http.mjs';

// ezPay 電子發票（藍新旗下加值中心）開立發票 API
// 依據官方《電子發票技術串接手冊》EZP_INVI_1.2.1 第四章、附件一/二：
// - 開立：測試 https://cinv.ezpay.com.tw/Api/invoice_issue
//         正式 https://inv.ezpay.com.tw/Api/invoice_issue
// - 外層 MerchantID_ + PostData_；PostData_ 為參數 query string 手動補
//   PKCS7 padding（blocksize=32，與藍新金流的 16 不同）後 AES-256-CBC
//   加密、轉小寫 hex。
// - 回傳 JSON { Status, Message, Result }，Result 為 JSON 字串需再 parse；
//   CheckCode 以五欄排序串接、前後加 HashIV/HashKey 後 SHA256 大寫驗證。
// 註：官網已有 1.2.2 版手冊（2024-05-09），正式上線前應再核對差異。

export function splitTax(totalAmt) {
  // 含稅總額拆未稅銷售額與 5% 稅額；與手冊查詢範例一致
  // （TotalAmt=1400 -> Amt=1333、TaxAmt=67）。
  const amt = Math.round(totalAmt / 1.05);
  return { amt, taxAmt: totalAmt - amt };
}

export function invoiceCheckCode(result, hashKey, hashIv) {
  const fields = {
    InvoiceTransNo: result.InvoiceTransNo,
    MerchantID: result.MerchantID,
    MerchantOrderNo: result.MerchantOrderNo,
    RandomNum: result.RandomNum,
    TotalAmt: result.TotalAmt
  };
  const sorted = Object.keys(fields).sort()
    .map(key => `${key}=${fields[key]}`).join('&');
  const raw = `HashIV=${hashIv}&${sorted}&HashKey=${hashKey}`;
  return crypto.createHash('sha256').update(raw).digest('hex').toUpperCase();
}

export function createEzPayInvoice(config = {}) {
  const env = config.env === 'production' ? 'production' : 'test';
  const baseUrl = env === 'production' ? 'https://inv.ezpay.com.tw' : 'https://cinv.ezpay.com.tw';
  const { merchantId = '', hashKey = '', hashIv = '' } = config;
  const enabled = Boolean(merchantId && hashKey && hashIv);

  function assertEnabled() {
    if (!enabled) {
      throw new PaymentDisabledError('ezPay 電子發票尚未設定（缺商店代號或金鑰），開票功能停用中');
    }
  }

  // 組開立發票請求（不送出，方便測試）。
  // buyer: { name, email, ubn, carrierType, carrierNum, loveCode }
  // 有統編視為 B2B（PrintFlag=Y、品項金額未稅）；否則 B2C，
  // 無載具無捐贈時 PrintFlag=Y（手冊規定），有載具/捐贈則 N。
  function buildIssueRequest({ merchantOrderNo, totalAmt, itemName, buyer = {} }) {
    assertEnabled();
    const isB2B = Boolean(buyer.ubn);
    const { amt, taxAmt } = splitTax(totalAmt);
    const hasCarrier = !isB2B && Boolean(buyer.carrierType);
    const hasLoveCode = !isB2B && Boolean(buyer.loveCode);
    const params = {
      RespondType: 'JSON',
      Version: '1.5',
      TimeStamp: Math.floor(Date.now() / 1000),
      TransNum: '',
      MerchantOrderNo: merchantOrderNo,
      Status: '1',
      CreateStatusTime: '',
      Category: isB2B ? 'B2B' : 'B2C',
      BuyerName: String(buyer.name || '台語嘛耶通會員').slice(0, isB2B ? 60 : 30),
      BuyerUBN: buyer.ubn || '',
      BuyerAddress: '',
      BuyerEmail: buyer.email || '',
      CarrierType: hasCarrier ? String(buyer.carrierType) : '',
      // 手冊要求 CarrierNum 先 rawurlencode 再進 query string（編碼兩次）。
      CarrierNum: hasCarrier ? encodeURIComponent(String(buyer.carrierNum || '')) : '',
      LoveCode: hasLoveCode ? String(buyer.loveCode) : '',
      PrintFlag: isB2B || (!hasCarrier && !hasLoveCode) ? 'Y' : 'N',
      KioskPrintFlag: '',
      TaxType: '1',
      TaxRate: 5,
      Amt: amt,
      TaxAmt: taxAmt,
      TotalAmt: totalAmt,
      ItemName: itemName,
      ItemCount: 1,
      ItemUnit: '月',
      ItemPrice: isB2B ? amt : totalAmt,
      ItemAmt: isB2B ? amt : totalAmt,
      Comment: ''
    };
    return {
      url: `${baseUrl}/Api/invoice_issue`,
      body: toQueryString({
        MerchantID_: merchantId,
        PostData_: aesEncrypt(toQueryString(params), hashKey, hashIv, 32)
      }),
      params
    };
  }

  async function issueInvoice(input, fetchFn = fetch) {
    const { url, body } = buildIssueRequest(input);
    const response = await fetchWithTimeout(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body
    }, { timeoutMs: 20000, label: 'ezPay 電子發票', fetchFn });
    const payload = await response.json();
    if (payload.Status !== 'SUCCESS') {
      const error = new Error(`ezPay 開票失敗：${payload.Status} ${payload.Message || ''}`.trim());
      error.code = payload.Status;
      throw error;
    }
    const result = typeof payload.Result === 'string'
      ? JSON.parse(payload.Result)
      : payload.Result;
    if (result.CheckCode && result.CheckCode !== invoiceCheckCode(result, hashKey, hashIv)) {
      throw new Error('ezPay 回傳 CheckCode 驗證失敗');
    }
    return result;
  }

  return { enabled, env, baseUrl, merchantId, buildIssueRequest, issueInvoice };
}
