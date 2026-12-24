import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PLANS } from './subscription.mjs';

// 訂單/委託紀錄存 data/orders.json（比照 subscriptions.json）。
// 藍新 notify 可能重送（首期還可能同時經 ReturnURL 與 NotifyURL 到達），
// 以 TradeNo 做冪等：同一筆授權只開通/開票一次；開票失敗記錄待重試，
// 重複通知或 retryPendingInvoices() 會再嘗試，不影響付款結果。

// db 為選用的 MySQL adapter（src/lib/db.mjs），用法同 subscription store：
// 未啟用時純 JSON；啟用時 init() 載入快照（DB 為空則匯入 JSON），
// mutation 寫 JSON 備援並非同步 write-through 到 orders 表。
export function createBilling({ rootDir, store, newebpay, ezpay, publicBaseUrl, db = null, notifyPaymentFailure = null }) {
  const file = path.join(rootDir, 'data', 'orders.json');
  const dbEnabled = Boolean(db?.enabled);
  let cache = null;
  let writeQueue = Promise.resolve();
  const loadFromFile = () => {
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { orders: {}, ...d };
    } catch {
      return { orders: {} };
    }
  };
  const load = () => {
    if (!cache) cache = loadFromFile();
    return cache;
  };
  const writeFile = d => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(d, null, 2));
  };
  const save = d => {
    cache = d;
    writeFile(d);
    if (dbEnabled) {
      const snapshot = structuredClone(d);
      writeQueue = writeQueue
        .then(() => db.saveOrders(snapshot))
        .catch(error => console.error('[db] orders 寫入失敗（JSON 備援仍在）：', error.message));
    }
  };

  async function init() {
    if (!dbEnabled) return { enabled: false };
    try {
      await db.init();
      const snapshot = await db.loadOrders();
      if (Object.keys(snapshot.orders || {}).length) {
        cache = { orders: {}, ...snapshot };
        writeFile(cache);
        return { enabled: true, source: 'mysql' };
      }
      cache = loadFromFile();
      await db.saveOrders(structuredClone(cache));
      if (db.flush) await db.flush();
      return { enabled: true, source: 'json-import' };
    } catch (error) {
      console.error('[db] orders 初始化失敗，改用 JSON 儲存：', error.message);
      cache = loadFromFile();
      return { enabled: true, source: 'json-fallback', error: error.message };
    }
  }

  function activeOrderFor(userId) {
    return Object.values(load().orders)
      .filter(o => o.userId === userId && o.status === 'active')
      .sort((a, b) => b.createdAt - a.createdAt)[0] || null;
  }

  function createOrder(userId, { tier, payerEmail, buyer = {} } = {}) {
    const plan = PLANS[tier];
    if (!plan) return { ok: false, error: '方案不正確' };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(payerEmail || ''))) {
      return { ok: false, error: '請填寫正確的付款人電子信箱' };
    }
    if (buyer.carrierType && buyer.loveCode) {
      return { ok: false, error: '載具與捐贈碼只能擇一' };
    }
    if (buyer.ubn && !/^\d{8}$/.test(String(buyer.ubn))) {
      return { ok: false, error: '統一編號須為 8 碼數字' };
    }
    if (buyer.loveCode && !/^\d{3,7}$/.test(String(buyer.loveCode))) {
      return { ok: false, error: '捐贈碼須為 3 到 7 碼數字' };
    }
    const existing = activeOrderFor(userId);
    if (existing) {
      return {
        ok: false,
        error: existing.tier === tier
          ? '你已經訂閱這個方案了'
          : '你已有進行中的訂閱，請先取消目前方案，到期後再訂閱其他方案'
      };
    }
    const merOrderNo = `MT${Date.now().toString(36).toUpperCase()}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const order = {
      merOrderNo,
      userId,
      tier,
      amount: plan.amount,
      payerEmail,
      buyer: {
        name: buyer.name || '',
        email: buyer.email || payerEmail,
        ubn: buyer.ubn || '',
        carrierType: buyer.carrierType || '',
        carrierNum: buyer.carrierNum || '',
        loveCode: buyer.loveCode || ''
      },
      status: 'pending',
      periodNo: null,
      createdAt: Date.now(),
      auths: []
    };
    const form = newebpay.buildPeriodForm({
      merOrderNo,
      amount: plan.amount,
      prodDesc: plan.name,
      payerEmail,
      notifyUrl: `${publicBaseUrl}/api/payment/notify`,
      returnUrl: `${publicBaseUrl}/api/payment/return`,
      backUrl: `${publicBaseUrl}/`,
      periodPoint: String(new Date().getDate()).padStart(2, '0')
    });
    const d = load();
    d.orders[merOrderNo] = order;
    save(d);
    return { ok: true, merOrderNo, form };
  }

  function expiryFrom(result) {
    const graceMs = 3 * 24 * 60 * 60 * 1000;
    if (result.NextAuthDate) {
      const t = Date.parse(`${result.NextAuthDate}T23:59:59+08:00`);
      if (t) return t + graceMs;
    }
    if (result.DateArray) {
      const dates = String(result.DateArray).split(',').map(s => s.trim()).filter(Boolean);
      if (dates[1]) {
        const t = Date.parse(`${dates[1]}T23:59:59+08:00`);
        if (t) return t + graceMs;
      }
    }
    return Date.now() + 31 * 24 * 60 * 60 * 1000;
  }

  async function tryIssueInvoice(order, auth) {
    if (!ezpay.enabled) {
      auth.invoiceStatus = 'pending';
      auth.invoiceError = 'ezPay 尚未設定';
      return;
    }
    try {
      const result = await ezpay.issueInvoice({
        // MerchantOrderNo 上限 20 字，TradeNo 本身唯一且長度符合。
        merchantOrderNo: String(auth.tradeNo).slice(0, 20),
        totalAmt: order.amount,
        itemName: PLANS[order.tier].name,
        buyer: order.buyer
      });
      auth.invoiceStatus = 'issued';
      auth.invoiceNumber = result.InvoiceNumber || null;
      auth.invoiceTransNo = result.InvoiceTransNo || null;
      delete auth.invoiceError;
    } catch (error) {
      // 開票失敗不能讓付款流程失敗：記錄待重試。
      auth.invoiceStatus = 'pending';
      auth.invoiceError = error.message;
    }
  }


  // 付款失敗通知付款人（LINE push 由 server 注入）；同一失敗重複
  // notify 不重複打擾。通知失敗只記錄，不影響回呼處理。
  async function notifyFailure(order) {
    if (!notifyPaymentFailure || !order.userId || !order.lastFailure) return;
    if (order.lastFailure.notifiedAt) return;
    try {
      await notifyPaymentFailure(order);
      order.lastFailure.notifiedAt = Date.now();
      delete order.lastFailure.notifyError;
    } catch (error) {
      order.lastFailure.notifyError = error.message;
    }
    const d = load();
    if (d.orders[order.merOrderNo]) {
      d.orders[order.merOrderNo].lastFailure = order.lastFailure;
      save(d);
    }
  }

  // 處理已解密的藍新回傳 payload（ReturnURL 與 NotifyURL 共用）。
  async function handlePeriodPayload(payload) {
    const result = payload.Result || {};
    const merOrderNo = result.MerchantOrderNo || result.MerOrderNo;
    const d = load();
    const order = d.orders[merOrderNo];
    if (!order) return { ok: false, error: '找不到訂單' };
    if (result.PeriodNo) order.periodNo = result.PeriodNo;

    const success = payload.Status === 'SUCCESS'
      && (!result.RespondCode || result.RespondCode === '00');
    if (!success) {
      const previous = order.lastFailure;
      order.lastFailure = {
        status: payload.Status,
        message: payload.Message || '',
        at: Date.now(),
        // 同一失敗重複 notify 保留已通知標記，不重複打擾付款人。
        ...(previous && previous.status === payload.Status
          && previous.message === (payload.Message || '') && previous.notifiedAt
          ? { notifiedAt: previous.notifiedAt } : {})
      };
      if (order.status === 'pending') order.status = 'failed';
      save(d);
      await notifyFailure(order);
      return { ok: true, paid: false, order };
    }

    const amount = Number(result.AuthAmt ?? result.PeriodAmt);
    if (amount && amount !== order.amount) {
      order.lastFailure = { status: 'AMOUNT_MISMATCH', message: `授權金額 ${amount} 與訂單 ${order.amount} 不符`, at: Date.now() };
      save(d);
      await notifyFailure(order);
      return { ok: false, error: '授權金額與訂單不符' };
    }

    const tradeNo = String(result.TradeNo || '');
    let auth = order.auths.find(a => a.tradeNo === tradeNo && tradeNo);
    const duplicate = Boolean(auth);
    if (!auth) {
      auth = {
        tradeNo,
        authDate: result.AuthDate || result.AuthTime || null,
        alreadyTimes: result.AlreadyTimes ? Number(result.AlreadyTimes) : 1,
        amount: order.amount,
        invoiceStatus: 'pending',
        at: Date.now()
      };
      order.auths.push(auth);
    }
    order.status = order.status === 'cancelled' ? 'cancelled' : 'active';
    save(d);

    if (!duplicate) {
      store.activatePaid(order.userId, order.tier, expiryFrom(result));
    }
    if (auth.invoiceStatus !== 'issued') {
      await tryIssueInvoice(order, auth);
      const d2 = load();
      const fresh = d2.orders[merOrderNo];
      const freshAuth = fresh?.auths.find(a => a.tradeNo === tradeNo);
      if (freshAuth) Object.assign(freshAuth, auth);
      save(d2);
    }
    return { ok: true, paid: true, duplicate, order };
  }

  async function retryPendingInvoices() {
    // ezPay 未設定/合約未啟用前不空轉：不改訂單、不寫檔。
    if (!ezpay.enabled) return 0;
    const d = load();
    let retried = 0;
    for (const order of Object.values(d.orders)) {
      for (const auth of order.auths) {
        if (auth.invoiceStatus === 'pending') {
          await tryIssueInvoice(order, auth);
          retried++;
        }
      }
    }
    save(d);
    return retried;
  }

  async function cancelSubscription(userId) {
    const order = activeOrderFor(userId);
    if (!order) return { ok: false, error: '沒有進行中的訂閱' };
    if (!order.periodNo) return { ok: false, error: '委託單號尚未回傳，請稍後再試' };
    const payload = await newebpay.alterStatus({
      merOrderNo: order.merOrderNo,
      periodNo: order.periodNo,
      alterType: 'terminate'
    });
    const status = payload?.Status || payload?.status || payload?.Result?.Status || '';
    const message = payload?.Message || payload?.message || payload?.Result?.Message || '';
    // 藍新 AlterStatus 成功回傳未必帶 Status=SUCCESS（2026-12-22 實測：
    // 委託已終止、收到終止通知信，畫面卻顯示 undefined）。Result 帶委託
    // 資料、或訊息明示已終止，都視為取消成功並同步本地狀態。
    const terminated = status === 'SUCCESS'
      || Boolean(payload?.Result?.PeriodNo || payload?.Result?.AlterType)
      || /已終止|終止委託/.test(message);
    if (!terminated) {
      console.error('[billing] cancel failed', { status: status || '(empty)', message, keys: Object.keys(payload || {}) });
      return { ok: false, error: `取消訂閱失敗：${status || 'UNKNOWN'} ${message || '藍新未回傳錯誤原因'}`.trim() };
    }
    const d = load();
    d.orders[order.merOrderNo].status = 'cancelled';
    d.orders[order.merOrderNo].cancelledAt = Date.now();
    save(d);
    // 已付費期間用到到期日，不立即停用。
    store.markCancelled(userId);
    return { ok: true, ...store.status(userId) };
  }

  // --- 管理後台訂單/對帳 -------------------------------------------------
  function listOrders() {
    return Object.values(load().orders)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
      .map(o => ({
        merOrderNo: o.merOrderNo, userId: o.userId, tier: o.tier,
        amount: o.amount, payerEmail: o.payerEmail, status: o.status,
        periodNo: o.periodNo || null, createdAt: o.createdAt,
        cancelledAt: o.cancelledAt || null,
        lastFailure: o.lastFailure || null,
        handledAt: o.handledAt || null, handledBy: o.handledBy || null,
        auths: (o.auths || []).map(a => ({
          tradeNo: a.tradeNo, authDate: a.authDate, amount: a.amount,
          invoiceStatus: a.invoiceStatus, invoiceNumber: a.invoiceNumber || null,
          invoiceError: a.invoiceError || null, at: a.at
        }))
      }));
  }
  function markOrderHandled(merOrderNo, handledBy = null) {
    const d = load();
    const order = d.orders[String(merOrderNo || '')];
    if (!order) return { ok: false, status: 404, error: '找不到這筆訂單' };
    order.handledAt = Date.now();
    order.handledBy = handledBy;
    save(d);
    return { ok: true, merOrderNo: order.merOrderNo, handledAt: order.handledAt };
  }
  // 管理員手動同步取消：藍新委託已終止（有終止通知信）但 AlterStatus
  // 回傳無法判讀時，用此把本地訂單與訂閱狀態改為已取消，不再呼叫藍新。
  function markOrderCancelled(merOrderNo, handledBy = null) {
    const d = load();
    const order = d.orders[String(merOrderNo || '')];
    if (!order) return { ok: false, status: 404, error: '找不到這筆訂單' };
    order.status = 'cancelled';
    order.cancelledAt = Date.now();
    order.handledBy = handledBy;
    save(d);
    store.markCancelled(order.userId);
    return { ok: true, merOrderNo: order.merOrderNo, status: order.status };
  }
  async function retryInvoice(merOrderNo) {
    const d = load();
    const order = d.orders[String(merOrderNo || '')];
    if (!order) return { ok: false, status: 404, error: '找不到這筆訂單' };
    if (!ezpay.enabled) {
      return { ok: false, status: 503, error: 'ezPay 發票尚未設定金鑰，無法重試開票' };
    }
    const pending = (order.auths || []).filter(a => a.invoiceStatus !== 'issued');
    if (!pending.length) return { ok: false, status: 400, error: '這筆訂單沒有待開立的發票' };
    for (const auth of pending) await tryIssueInvoice(order, auth);
    save(d);
    const stillPending = pending.filter(a => a.invoiceStatus !== 'issued');
    return {
      ok: stillPending.length === 0,
      merOrderNo: order.merOrderNo,
      issued: pending.length - stillPending.length,
      pending: stillPending.length,
      error: stillPending.length ? (stillPending[0].invoiceError || '開票仍失敗') : undefined
    };
  }
  function exportBackup() {
    return structuredClone(load());
  }


  // pending 發票自動重試排程：啟動後先跑一次，之後每 intervalMs
  // 跑一次（預設 6 小時）；重疊執行直接跳過，timer unref 不擋關機。
  // 回傳 stop()。intervalMs <= 0 表示停用。
  function startInvoiceRetryScheduler({ intervalMs = 6 * 60 * 60 * 1000, initialDelayMs = 60 * 1000 } = {}) {
    if (!intervalMs || intervalMs <= 0) return () => {};
    let running = false;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        const retried = await retryPendingInvoices();
        if (retried) console.log(`[billing] pending 發票自動重試 ${retried} 筆`);
      } catch (error) {
        console.error('[billing] pending 發票自動重試失敗：', error.message);
      } finally {
        running = false;
      }
    };
    const initial = setTimeout(tick, initialDelayMs);
    initial.unref?.();
    const timer = setInterval(tick, intervalMs);
    timer.unref?.();
    return () => { clearTimeout(initial); clearInterval(timer); };
  }

  return {
    createOrder, handlePeriodPayload, retryPendingInvoices, startInvoiceRetryScheduler, cancelSubscription, activeOrderFor,
    listOrders, markOrderHandled, markOrderCancelled, retryInvoice, exportBackup,
    init,
    flush: () => writeQueue
  };
}
