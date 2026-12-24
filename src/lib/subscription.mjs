import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const FAMILY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const TRIAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TRIAL_QUOTA = 30;

// 定案方案（Lin 2026-12-14）：家庭版 NT$149/月 200 句、Plus NT$249/月 500 句。
// caregivers = 可綁定看護人數（家庭 1、Plus 2）。
// 台灣時間月份字串 YYYY-MM（額度切月用）。
export function taipeiMonth(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit'
  }).format(date);
}

export const PLANS = {
  family: { tier: 'family', name: '台語嘛耶通家庭版', amount: 149, quota: 200, caregivers: 1 },
  plus: { tier: 'plus', name: '台語嘛耶通家庭 Plus', amount: 249, quota: 500, caregivers: 2 }
};

// db 為選用的 MySQL adapter（src/lib/db.mjs）；未提供或未啟用時
// 行為與原本純 JSON 完全相同。啟用時：init() 從 MySQL 載入快照到
// 記憶體（DB 為空但 JSON 有資料時，將 JSON 匯入 DB 完成搬移），
// 之後同步介面不變，每次 mutation 寫 JSON 備援並非同步
// write-through 到 MySQL。
export function createStore(rootDir, { db = null } = {}) {
  const file = path.join(rootDir, 'data', 'subscriptions.json');
  const codesFile = path.join(rootDir, 'config', 'invite-codes.json');
  const dbEnabled = Boolean(db?.enabled);
  let cache = null;
  let writeQueue = Promise.resolve();

  const loadFromFile = () => {
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { users: {}, usedCodes: {}, dynamicCodes: {}, adminCodes: {}, adminUsers: {}, adminSessions: {}, institutionInquiries: {}, translationRecords: {}, favorites: {}, ...d, adminCodes: d.adminCodes || {}, adminUsers: d.adminUsers || {}, adminSessions: d.adminSessions || {}, institutionInquiries: d.institutionInquiries || {}, translationRecords: d.translationRecords || {}, favorites: d.favorites || {} };
    } catch {
      return { users: {}, usedCodes: {}, dynamicCodes: {}, adminCodes: {}, adminUsers: {}, adminSessions: {}, institutionInquiries: {}, translationRecords: {}, favorites: {} };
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
        .then(() => db.saveSubscriptions(snapshot))
        .catch(error => console.error('[db] subscriptions 寫入失敗（JSON 備援仍在）：', error.message));
    }
  };

  async function init() {
    if (!dbEnabled) return { enabled: false };
    try {
      await db.init();
      const snapshot = await db.loadSubscriptions();
      const hasData = Object.keys(snapshot.users || {}).length
        || Object.keys(snapshot.usedCodes || {}).length
        || Object.keys(snapshot.dynamicCodes || {}).length
        || Object.keys(snapshot.adminCodes || {}).length
        || Object.keys(snapshot.adminUsers || {}).length
        || Object.keys(snapshot.institutionInquiries || {}).length
        || Object.keys(snapshot.translationRecords || {}).length
        || Object.keys(snapshot.favorites || {}).length;
      if (hasData) {
        cache = { users: {}, usedCodes: {}, dynamicCodes: {}, adminCodes: {}, adminUsers: {}, adminSessions: {}, institutionInquiries: {}, translationRecords: {}, favorites: {}, ...snapshot, adminCodes: snapshot.adminCodes || {}, adminUsers: snapshot.adminUsers || {}, adminSessions: snapshot.adminSessions || {}, institutionInquiries: snapshot.institutionInquiries || {}, translationRecords: snapshot.translationRecords || {}, favorites: snapshot.favorites || {} };
        writeFile(cache);
        return { enabled: true, source: 'mysql' };
      }
      // DB 為空：把既有 JSON 資料匯入 DB，完成一次性搬移。
      cache = loadFromFile();
      await db.saveSubscriptions(structuredClone(cache));
      if (db.flush) await db.flush();
      return { enabled: true, source: 'json-import' };
    } catch (error) {
      // DB 連不上不中斷服務：退回 JSON，之後的 write-through 會再嘗試。
      console.error('[db] 初始化失敗，改用 JSON 儲存：', error.message);
      cache = loadFromFile();
      return { enabled: true, source: 'json-fallback', error: error.message };
    }
  }
  // 額度月份以台灣時間切月（每月 1 日 00:00 重置），不用 UTC。
  const month = taipeiMonth;
  const staticCodes = () => {
    try {
      return JSON.parse(fs.readFileSync(codesFile, 'utf8')).codes || [];
    } catch {
      return [];
    }
  };

  const isPaid = u => u.plan === 'family' && u.expiresAt > Date.now();
  const tierOf = u => (PLANS[u.tier] ? u.tier : 'family');
  // 機構自訂條件優先於方案預設；未設定（null/undefined）才用方案值。
  const quotaFor = (u, tier = tierOf(u)) => (
    Number.isInteger(u.customQuota) ? u.customQuota : PLANS[tier].quota
  );
  const caregiverLimitFor = (u, tier = tierOf(u)) => (
    Number.isInteger(u.customCaregivers) ? u.customCaregivers : PLANS[tier].caregivers
  );
  const parseCustomLimit = (value, min, max, label) => {
    if (value === undefined || value === null || value === '') return { ok: true, value: null };
    if (typeof value !== 'number' && typeof value !== 'string') {
      return { ok: false, error: `${label}須為 ${min}–${max} 的整數` };
    }
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
      return { ok: false, error: `${label}須為 ${min}–${max} 的整數` };
    }
    return { ok: true, value: parsed };
  };
  const parseCustomLimits = ({ quota, caregivers } = {}) => {
    const parsedQuota = parseCustomLimit(quota, 1, 100000, '自訂句數');
    if (!parsedQuota.ok) return parsedQuota;
    const parsedCaregivers = parseCustomLimit(caregivers, 1, 20, '自訂看護人數');
    if (!parsedCaregivers.ok) return parsedCaregivers;
    return { ok: true, quota: parsedQuota.value, caregivers: parsedCaregivers.value };
  };
  const applyCustomLimits = (u, { quota, caregivers }) => {
    if (quota === null) delete u.customQuota; else u.customQuota = quota;
    if (caregivers === null) delete u.customCaregivers; else u.customCaregivers = caregivers;
  };

  // 試用：新使用者第一次出現時起算 7 天或 30 句，先到為止，一次性。
  // 已付費/已綁定看護的舊資料不補發試用，避免影響 Lin 目前的家庭版綁定。
  function ensureTrial(d, userId) {
    if (!userId) return null;
    let u = d.users[userId];
    if (!u) {
      u = { trialEndsAt: Date.now() + TRIAL_TTL_MS, trialUsed: 0 };
      d.users[userId] = u;
      save(d);
    } else if (u.trialEndsAt === undefined && !isPaid(u) && !u.boundBy && u.plan !== 'family') {
      u.trialEndsAt = Date.now() + TRIAL_TTL_MS;
      u.trialUsed = u.trialUsed || 0;
      save(d);
    }
    return u;
  }

  // 舊版每人一份用量的一次性合併：本月第一次讀取時，把家長與
  // 已綁定看護本月已用句數加總進家長共用池，看護個人計數歸零。
  function ensurePool(d, ownerId) {
    const owner = d.users[ownerId];
    if (!owner || owner.poolMonth === month()) return;
    let total = owner.month === month() ? owner.used || 0 : 0;
    for (const member of Object.values(d.users)) {
      if (member.boundBy === ownerId && member.month === month()) {
        total += member.used || 0;
        member.used = 0;
      }
    }
    owner.month = month();
    owner.used = total;
    owner.poolMonth = month();
    save(d);
  }

  const refundedConsumptions = new Set();

  function status(userId) {
    const d = load();
    const u = ensureTrial(d, userId) || {};
    const role = u.role || (u.boundBy ? 'caregiver' : 'owner');
    if (isPaid(u)) {
      // 家庭共用池：額度與用量都以家長（owner）為準，家長＋看護
      // 合計 200／500 句（廣告文案），不是每人一份。
      ensurePool(d, familyOwnerId(d, userId));
      const owner = d.users[familyOwnerId(d, userId)] || u;
      const tier = tierOf(owner);
      const quota = quotaFor(owner, tier);
      const used = owner.month === month() ? owner.used || 0 : 0;
      return {
        plan: tier, tier, quota, used,
        remaining: Math.max(0, quota - used),
        expiresAt: u.expiresAt || null,
        trialEndsAt: u.trialEndsAt || null,
        autoRenew: Boolean(u.autoRenew),
        customQuota: Number.isInteger(owner.customQuota) ? owner.customQuota : null,
        customCaregivers: Number.isInteger(owner.customCaregivers) ? owner.customCaregivers : null,
        role
      };
    }
    const trialActive = u.trialEndsAt > Date.now() && (u.trialUsed || 0) < TRIAL_QUOTA;
    if (trialActive) {
      const used = u.trialUsed || 0;
      return {
        plan: 'trial', tier: null, quota: TRIAL_QUOTA, used,
        remaining: Math.max(0, TRIAL_QUOTA - used),
        expiresAt: null, trialEndsAt: u.trialEndsAt,
        autoRenew: false, role
      };
    }
    return {
      plan: 'free', tier: null, quota: 0, used: u.trialUsed || 0, remaining: 0,
      expiresAt: u.expiresAt || null, trialEndsAt: u.trialEndsAt || null,
      autoRenew: false, role
    };
  }

  function consume(userId) {
    // No verified identity, no paid-API usage. Anonymous requests must not
    // bypass the monthly quota.
    if (!userId) return { ok: false, error: '請在 LINE 裡開啟再使用', ...status('') };
    const s = status(userId);
    if (s.remaining <= 0) return { ok: false, ...s };
    const d = load();
    const u = d.users[userId] || {};
    // consumption 憑證供翻譯失敗時 refund() 退回同一句；id 冪等，
    // 同一憑證只能退一次，不會重複退額度。
    const consumption = { id: crypto.randomUUID(), userId, plan: s.plan, month: month() };
    if (s.plan === 'trial') {
      u.trialUsed = (u.trialUsed || 0) + 1;
      d.users[userId] = u;
    } else {
      const ownerId = familyOwnerId(d, userId);
      const owner = d.users[ownerId] || u;
      if (owner.month !== month()) { owner.month = month(); owner.used = 0; owner.poolMonth = month(); }
      owner.used = (owner.used || 0) + 1;
      consumption.ownerId = ownerId;
      d.users[ownerId] = owner;
    }
    save(d);
    return { ok: true, ...status(userId), consumption };
  }

  // 翻譯失敗退回已扣的一句（STT 聽不清、LLM 空回、TTS 失敗等）。
  function refund(consumption) {
    if (!consumption?.id || refundedConsumptions.has(consumption.id)) {
      return { ok: false, error: '無可退回的扣句紀錄' };
    }
    const d = load();
    if (consumption.plan === 'trial') {
      const u = d.users[consumption.userId];
      if (!u) return { ok: false, error: '找不到使用者' };
      u.trialUsed = Math.max(0, (u.trialUsed || 0) - 1);
    } else {
      const owner = d.users[consumption.ownerId || consumption.userId];
      if (!owner) return { ok: false, error: '找不到家庭方案' };
      // 跨月後舊月份用量已重置，不扣新月份額度。
      if (owner.month === consumption.month) {
        owner.used = Math.max(0, (owner.used || 0) - 1);
      }
    }
    refundedConsumptions.add(consumption.id);
    if (refundedConsumptions.size > 5000) refundedConsumptions.clear();
    save(d);
    return { ok: true, ...status(consumption.userId) };
  }

  function redeem(userId, code) {
    code = String(code || '').trim().toUpperCase();
    if (!userId) return { ok: false, error: '請在 LINE 裡開啟再綁定' };
    const d = load();
    const dyn = d.dynamicCodes[code];
    const adminCode = (d.adminCodes || {})[code];
    if (!staticCodes().includes(code) && !dyn && !adminCode) return { ok: false, error: '邀請碼不正確' };
    if (adminCode && (adminCode.usedBy || adminCode.usedAt)) {
      return { ok: false, error: '這組邀請碼已被使用' };
    }
    if (dyn) {
      const expiresAt = dyn.expiresAt || (dyn.createdAt || 0) + INVITE_TTL_MS;
      if (expiresAt <= Date.now()) return { ok: false, error: '這組邀請碼已過期，請家長重新產生 QR Code' };
      if (d.usedCodes[code]) return { ok: false, error: '這組邀請碼已使用過，請家長重新產生 QR Code' };
      const owner = d.users[dyn.owner] || {};
      if (!isPaid(owner)) return { ok: false, error: '家長的家庭方案已到期，請家長先續訂' };
      const limit = caregiverLimitFor(owner);
      const bound = Object.values(d.users).filter(x => x.boundBy === dyn.owner && x.plan === 'family').length;
      if (bound >= limit) return { ok: false, error: '已綁定的看護人數已達方案上限' };
    } else if (!adminCode && d.usedCodes[code] && d.usedCodes[code] !== userId) {
      return { ok: false, error: '這組邀請碼已被使用' };
    }
    d.usedCodes[code] = userId;
    const u = d.users[userId] || {};
    u.plan = 'family';
    if (dyn) {
      const owner = d.users[dyn.owner] || {};
      u.boundBy = dyn.owner;
      u.role = 'caregiver';
      u.tier = tierOf(owner);
      u.expiresAt = owner.expiresAt;
      // 看護跟隨家長的機構自訂條件，避免家長 300 句、看護仍被方案預設卡住。
      applyCustomLimits(u, {
        quota: Number.isInteger(owner.customQuota) ? owner.customQuota : null,
        caregivers: Number.isInteger(owner.customCaregivers) ? owner.customCaregivers : null
      });
    } else if (adminCode) {
      delete u.boundBy;
      u.role = 'owner';
      u.tier = PLANS[adminCode.tier] ? adminCode.tier : 'family';
      u.expiresAt = Date.now() + (Number(adminCode.days) || 30) * 24 * 60 * 60 * 1000;
      applyCustomLimits(u, {
        quota: Number.isInteger(adminCode.quota) ? adminCode.quota : null,
        caregivers: Number.isInteger(adminCode.caregivers) ? adminCode.caregivers : null
      });
      adminCode.usedBy = userId;
      adminCode.usedAt = Date.now();
    } else {
      u.tier = u.tier && PLANS[u.tier] ? u.tier : 'family';
      u.expiresAt = Date.now() + FAMILY_TTL_MS;
      // 靜態碼是標準方案，清除先前機構自訂值，避免額度殘留。
      applyCustomLimits(u, { quota: null, caregivers: null });
    }
    d.users[userId] = u;
    save(d);
    return { ok: true, ...status(userId) };
  }

  function createInvite(userId) {
    if (!userId) return { ok: false, error: '請在 LINE 裡開啟' };
    const s = status(userId);
    if (!PLANS[s.plan]) {
      return { ok: false, error: '先訂閱家庭方案，才能產生給看護的 QR Code' };
    }
    const d = load();
    const bound = Object.values(d.users).filter(x => x.boundBy === userId && x.plan === 'family').length;
    if (bound >= caregiverLimitFor(d.users[userId] || {}, s.tier)) {
      return { ok: false, error: '已綁定的看護人數已達方案上限，解除綁定或升級 Plus 後再產生' };
    }
    let code;
    do {
      // 48 bits from a CSPRNG; the old 24-bit Math.random code was guessable.
      code = 'FAMILY-' + crypto.randomBytes(6).toString('hex').toUpperCase();
    } while (d.dynamicCodes[code] || d.usedCodes[code]);
    d.dynamicCodes[code] = { owner: userId, createdAt: Date.now(), expiresAt: Date.now() + INVITE_TTL_MS };
    save(d);
    return { ok: true, code, expiresAt: d.dynamicCodes[code].expiresAt };
  }

  function members(userId) {
    if (!userId) return [];
    const d = load();
    // Only caregivers bound to this owner. Listing every unbound family user
    // leaked full LINE user IDs to anyone who asked.
    return Object.entries(d.users)
      .filter(([id, u]) => id !== userId && u.plan === 'family' && u.boundBy === userId)
      .map(([id, u]) => ({ id: id.slice(0, 8), memberId: id, expiresAt: u.expiresAt }));
  }

  function unbind(userId, memberId) {
    const d = load();
    const u = d.users[memberId];
    if (!userId || !u || u.boundBy !== userId) return { ok: false, error: '找不到這位看護' };
    u.plan = 'free';
    u.expiresAt = 0;
    u.role = 'owner';
    delete u.boundBy;
    delete u.tier;
    // 被解除綁定的看護不重新發試用，避免反覆綁定刷免費額度。
    u.trialEndsAt = 0;
    u.trialUsed = TRIAL_QUOTA;
    save(d);
    return { ok: true };
  }

  // 付款成功（首期或續期）後開通/續期。expiresAt 由呼叫端依藍新
  // NextAuthDate 推算；重複通知的冪等由 billing 層以 TradeNo 把關，
  // 這裡只做「到期日只往後延、不縮短」。
  function activatePaid(userId, tier, expiresAt) {
    if (!userId || !PLANS[tier]) return { ok: false, error: '方案不正確' };
    const d = load();
    const u = d.users[userId] || {};
    u.plan = 'family';
    u.tier = tier;
    u.role = u.boundBy ? u.role : 'owner';
    u.expiresAt = Math.max(u.expiresAt || 0, expiresAt || 0, Date.now() + FAMILY_TTL_MS);
    u.autoRenew = true;
    delete u.cancelledAt;
    d.users[userId] = u;
    // 同步已綁定看護的方案與到期日。
    for (const member of Object.values(d.users)) {
      if (member.boundBy === userId && member.plan === 'family') {
        member.tier = tier;
        member.expiresAt = u.expiresAt;
        applyCustomLimits(member, {
          quota: Number.isInteger(u.customQuota) ? u.customQuota : null,
          caregivers: Number.isInteger(u.customCaregivers) ? u.customCaregivers : null
        });
      }
    }
    save(d);
    return { ok: true, ...status(userId) };
  }

  // 取消自動續訂：不立即停用，已付費期間用到到期日為止。
  function markCancelled(userId) {
    const d = load();
    const u = d.users[userId];
    if (!u) return { ok: false, error: '找不到訂閱' };
    u.autoRenew = false;
    u.cancelledAt = Date.now();
    save(d);
    return { ok: true, ...status(userId) };
  }


  // --- 管理後台 ---------------------------------------------------------
  // adminCodes 由後台批次產生（機構/試用家庭用），與 config 靜態碼、
  // 家長產生的 dynamicCodes 分開記錄，可指定 tier 與天數、單次使用。
  function adminCreateCodes({ count, tier, days, note, quota, caregivers } = {}) {
    count = Number(count);
    days = Number(days);
    if (!Number.isInteger(count) || count < 1 || count > 200) {
      return { ok: false, error: '戶數須為 1–200 的整數' };
    }
    if (!PLANS[tier]) return { ok: false, error: '方案須為 family 或 plus' };
    if (!Number.isInteger(days) || days < 1 || days > 3650) {
      return { ok: false, error: '天數須為 1–3650 的整數' };
    }
    const custom = parseCustomLimits({ quota, caregivers });
    if (!custom.ok) return custom;
    const cleanNote = String(note || '').trim().slice(0, 200);
    const d = load();
    d.adminCodes = d.adminCodes || {};
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const taken = new Set([
      ...staticCodes(),
      ...Object.keys(d.dynamicCodes || {}),
      ...Object.keys(d.usedCodes || {}),
      ...Object.keys(d.adminCodes)
    ]);
    const codes = [];
    while (codes.length < count) {
      let suffix = '';
      while (suffix.length < 6) {
        for (const byte of crypto.randomBytes(12)) {
          // alphabet 恰 32 字元，byte % 32 無取模偏差。
          suffix += alphabet[byte % alphabet.length];
          if (suffix.length === 6) break;
        }
      }
      const code = `MAETONG-${suffix}`;
      if (taken.has(code)) continue;
      taken.add(code);
      const record = { tier, days, note: cleanNote, quota: custom.quota, caregivers: custom.caregivers, createdAt: Date.now(), usedBy: null, usedAt: null };
      d.adminCodes[code] = record;
      codes.push({ code, ...record });
    }
    save(d);
    return { ok: true, codes };
  }

  // 已產生邀請碼清單（僅後台 adminCodes，不含 config 靜態碼與
  // dynamicCodes），新到舊排序，供後台查使用狀態。
  function adminListCodes() {
    const d = load();
    return Object.entries(d.adminCodes || {})
      .map(([code, r]) => ({
        code,
        tier: r.tier || null,
        days: Number.isInteger(r.days) ? r.days : null,
        quota: Number.isInteger(r.quota) ? r.quota : null,
        caregivers: Number.isInteger(r.caregivers) ? r.caregivers : null,
        note: r.note || '',
        createdAt: r.createdAt || null,
        usedBy: r.usedBy || null,
        usedAt: r.usedAt || null,
        status: (r.usedBy || r.usedAt) ? '已使用' : '未使用'
      }))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0) || a.code.localeCompare(b.code));
  }

  // 刪除後台產生邀請碼：僅未使用可刪；已使用保留紀錄不可刪。
  // save() 同步 JSON 快照並 write-through MySQL admin_codes。
  function adminDeleteCode(code) {
    const key = String(code || '').trim();
    const d = load();
    const record = (d.adminCodes || {})[key];
    if (!record) return { ok: false, status: 404, error: '找不到這組邀請碼' };
    if (record.usedBy || record.usedAt) {
      return { ok: false, status: 400, error: '這組邀請碼已使用，不能刪除（保留紀錄）' };
    }
    delete d.adminCodes[key];
    save(d);
    return { ok: true, code: key };
  }

  function adminListUsers() {
    const d = load();
    const caregiversByOwner = {};
    for (const [id, u] of Object.entries(d.users)) {
      if (u.boundBy) (caregiversByOwner[u.boundBy] ||= []).push(id);
    }
    return Object.entries(d.users).map(([userId, u]) => ({
      userId,
      plan: u.plan || null,
      tier: u.tier || null,
      role: u.role || (u.boundBy ? 'caregiver' : 'owner'),
      boundBy: u.boundBy || null,
      caregivers: caregiversByOwner[userId] || [],
      expiresAt: u.expiresAt || null,
      month: u.month || null,
      used: u.month === month() ? u.used || 0 : 0,
      poolOwnerId: u.boundBy || userId,
      poolUsed: (() => { const o = d.users[u.boundBy || userId] || {}; return o.month === month() ? o.used || 0 : 0; })(),
      trialUsed: u.trialUsed || 0,
      trialEndsAt: u.trialEndsAt || null,
      autoRenew: Boolean(u.autoRenew),
      customQuota: Number.isInteger(u.customQuota) ? u.customQuota : null,
      customCaregivers: Number.isInteger(u.customCaregivers) ? u.customCaregivers : null
    }));
  }

  // 手動開通/延期（機構匯款、客服補償用）：到期日以「現在與原到期日
  // 取較晚者」為起點加天數，未到期續約不吃虧、已到期從今天起算。
  function adminActivate(userId, tier, days, { quota, caregivers } = {}) {
    userId = String(userId || '').trim();
    days = Number(days);
    if (!userId) return { ok: false, error: '缺少 userId' };
    if (!PLANS[tier]) return { ok: false, error: '方案須為 family 或 plus' };
    if (!Number.isInteger(days) || days < 1 || days > 3650) {
      return { ok: false, error: '天數須為 1–3650 的整數' };
    }
    const custom = parseCustomLimits({ quota, caregivers });
    if (!custom.ok) return custom;
    const d = load();
    const u = d.users[userId] || {};
    u.plan = 'family';
    u.tier = tier;
    // 手動開通的自訂欄位留空代表不變更既有自訂值；有填才覆寫該欄位。
    if (custom.quota !== null) u.customQuota = custom.quota;
    if (custom.caregivers !== null) u.customCaregivers = custom.caregivers;
    if (!u.boundBy) u.role = 'owner';
    u.expiresAt = Math.max(Date.now(), u.expiresAt || 0) + days * 24 * 60 * 60 * 1000;
    d.users[userId] = u;
    for (const member of Object.values(d.users)) {
      if (member.boundBy === userId && member.plan === 'family') {
        member.tier = tier;
        member.expiresAt = u.expiresAt;
        applyCustomLimits(member, {
          quota: Number.isInteger(u.customQuota) ? u.customQuota : null,
          caregivers: Number.isInteger(u.customCaregivers) ? u.customCaregivers : null
        });
      }
    }
    save(d);
    return {
      ok: true, userId, tier, expiresAt: u.expiresAt,
      customQuota: Number.isInteger(u.customQuota) ? u.customQuota : null,
      customCaregivers: Number.isInteger(u.customCaregivers) ? u.customCaregivers : null
    };
  }

  // 停用：到期日設為過去時間，保留資料（用量、綁定）供日後查詢/恢復。
  function adminDisable(userId) {
    userId = String(userId || '').trim();
    const d = load();
    const u = d.users[userId];
    if (!userId || !u) return { ok: false, error: '找不到這位使用者' };
    u.expiresAt = Date.now() - 1000;
    u.autoRenew = false;
    for (const member of Object.values(d.users)) {
      if (member.boundBy === userId && member.plan === 'family') {
        member.expiresAt = u.expiresAt;
      }
    }
    save(d);
    return { ok: true, userId, expiresAt: u.expiresAt };
  }


  // --- 管理人員（後台登入與權限） ---------------------------------------
  // 密碼以 crypto.scrypt 加鹽雜湊保存，絕不存明文；session token 只存
  // sha256 雜湊，8 小時到期。role: owner（全部）/ admin（營運）/
  // support（唯讀看用戶清單）。
  const ADMIN_ROLES = ['owner', 'admin', 'support'];
  const ADMIN_SESSION_TTL_MS = 8 * 60 * 60 * 1000;

  function hashPassword(password) {
    const salt = crypto.randomBytes(16);
    const hash = crypto.scryptSync(String(password), salt, 64);
    return `scrypt$16384$8$1$${salt.toString('base64')}$${hash.toString('base64')}`;
  }

  function verifyPassword(password, stored) {
    const parts = String(stored || '').split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    try {
      const salt = Buffer.from(parts[4], 'base64');
      const expected = Buffer.from(parts[5], 'base64');
      const actual = crypto.scryptSync(String(password), salt, expected.length, {
        N: Number(parts[1]), r: Number(parts[2]), p: Number(parts[3])
      });
      return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
    } catch {
      return false;
    }
  }

  const adminUserKey = username => String(username || '').trim().toLowerCase();
  const publicAdminUser = u => ({
    username: u.username,
    role: u.role,
    enabled: u.enabled !== false,
    createdAt: u.createdAt || null,
    lastLoginAt: u.lastLoginAt || null
  });

  function adminHasUsers() {
    return Object.keys(load().adminUsers || {}).length > 0;
  }

  function adminListAdminUsers() {
    return Object.values(load().adminUsers || {}).map(publicAdminUser);
  }

  function adminCreateUser({ username, password, role } = {}) {
    username = String(username || '').trim();
    if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) {
      return { ok: false, error: '帳號須為 3–32 字元的英數字、底線、點或連字號' };
    }
    if (!ADMIN_ROLES.includes(role)) return { ok: false, error: '角色須為 owner、admin 或 support' };
    if (String(password || '').length < 8) return { ok: false, error: '密碼至少 8 個字元' };
    const d = load();
    d.adminUsers = d.adminUsers || {};
    const key = adminUserKey(username);
    if (d.adminUsers[key]) return { ok: false, error: '這個帳號已存在' };
    const record = {
      username, passwordHash: hashPassword(password), role,
      enabled: true, createdAt: Date.now(), lastLoginAt: null
    };
    d.adminUsers[key] = record;
    save(d);
    return { ok: true, user: publicAdminUser(record) };
  }

  function adminUpdateUser({ username, role, enabled, password } = {}) {
    const d = load();
    d.adminUsers = d.adminUsers || {};
    const key = adminUserKey(username);
    const record = d.adminUsers[key];
    if (!record) return { ok: false, error: '找不到這位管理人員' };
    if (role !== undefined) {
      if (!ADMIN_ROLES.includes(role)) return { ok: false, error: '角色須為 owner、admin 或 support' };
      record.role = role;
    }
    if (enabled !== undefined) record.enabled = Boolean(enabled);
    if (password !== undefined && password !== '') {
      if (String(password).length < 8) return { ok: false, error: '密碼至少 8 個字元' };
      record.passwordHash = hashPassword(password);
    }
    // 停用或重設密碼後，既有 session 立即失效。
    if (record.enabled === false || (password !== undefined && password !== '')) {
      d.adminSessions = d.adminSessions || {};
      for (const [hash, session] of Object.entries(d.adminSessions)) {
        if (session.username === record.username) delete d.adminSessions[hash];
      }
    }
    save(d);
    return { ok: true, user: publicAdminUser(record) };
  }

  function adminLogin(username, password) {
    const d = load();
    const record = (d.adminUsers || {})[adminUserKey(username)];
    // 帳號不存在也跑一次雜湊驗證，避免用回應時間猜帳號是否存在。
    const valid = verifyPassword(password || '', record?.passwordHash
      || 'scrypt$16384$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==');
    if (!record || !valid || record.enabled === false) {
      return { ok: false, error: '帳號或密碼不正確' };
    }
    const token = crypto.randomBytes(32).toString('base64url');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    d.adminSessions = d.adminSessions || {};
    // 順手清掉過期 session。
    for (const [hash, session] of Object.entries(d.adminSessions)) {
      if (!session.expiresAt || session.expiresAt <= Date.now()) delete d.adminSessions[hash];
    }
    const expiresAt = Date.now() + ADMIN_SESSION_TTL_MS;
    d.adminSessions[tokenHash] = { username: record.username, createdAt: Date.now(), expiresAt };
    record.lastLoginAt = Date.now();
    save(d);
    return { ok: true, token, username: record.username, role: record.role, expiresAt };
  }

  function adminSession(token) {
    if (!token) return null;
    const d = load();
    const tokenHash = crypto.createHash('sha256').update(String(token)).digest('hex');
    const session = (d.adminSessions || {})[tokenHash];
    if (!session || !session.expiresAt || session.expiresAt <= Date.now()) return null;
    const record = (d.adminUsers || {})[adminUserKey(session.username)];
    if (!record || record.enabled === false) return null;
    return { username: record.username, role: record.role, expiresAt: session.expiresAt };
  }

  function adminLogout(token) {
    const d = load();
    const tokenHash = crypto.createHash('sha256').update(String(token || '')).digest('hex');
    if (d.adminSessions?.[tokenHash]) {
      delete d.adminSessions[tokenHash];
      save(d);
    }
    return { ok: true };
  }

  // --- 機構洽詢 ---------------------------------------------------------
  // 公開表單送出（不需 LINE 登入）；個資只存快照/資料庫，僅後台可看，
  // 公開 API 只回 ok，不回傳任何他人資料。
  function submitInstitutionInquiry(input = {}) {
    const clean = (value, max) => String(value ?? '').trim().slice(0, max);
    const company = clean(input.company, 100);
    const contact = clean(input.contact, 50);
    const phone = clean(input.phone, 50);
    const ubn = clean(input.ubn, 20);
    const email = clean(input.email, 254);
    const message = clean(input.message, 2000);
    if (!company) return { ok: false, error: '請填寫公司/機構名稱' };
    if (!contact) return { ok: false, error: '請填寫聯絡人' };
    if (!phone) return { ok: false, error: '請填寫電話或 LINE ID' };
    if (ubn && !/^\d{8}$/.test(ubn)) return { ok: false, error: '統一編號須為 8 碼數字' };
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { ok: false, error: '電子信箱格式不正確' };
    }
    let households = null;
    if (input.households !== undefined && input.households !== null && input.households !== '') {
      households = Number(input.households);
      if (!Number.isInteger(households) || households < 1 || households > 100000) {
        return { ok: false, error: '預估戶數須為正整數' };
      }
    }
    const d = load();
    d.institutionInquiries = d.institutionInquiries || {};
    let id;
    do { id = crypto.randomBytes(12).toString('hex'); } while (d.institutionInquiries[id]);
    d.institutionInquiries[id] = {
      id, company, ubn: ubn || null, contact, phone,
      email: email || null, households, message,
      status: 'new', createdAt: Date.now(), handledAt: null, handledBy: null
    };
    save(d);
    return { ok: true };
  }

  function adminListInquiries() {
    return Object.values(load().institutionInquiries || {})
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  function adminUpdateInquiry({ id, status } = {}, handledBy = null) {
    if (!['new', 'done'].includes(status)) return { ok: false, error: '狀態須為 new 或 done' };
    const d = load();
    const record = (d.institutionInquiries || {})[String(id || '')];
    if (!record) return { ok: false, error: '找不到這筆洽詢' };
    record.status = status;
    record.handledAt = status === 'done' ? Date.now() : null;
    record.handledBy = status === 'done' ? (handledBy || null) : null;
    save(d);
    return { ok: true, inquiry: { ...record } };
  }


  // --- 翻譯紀錄與常用句收藏 -------------------------------------------
  // 保留期依方案：試用/免費不保留、家庭 30 天、Plus 365 天、
  // 機構自訂條件 1095 天。到期紀錄在寫入/讀取時順手清理。
  const DAY_MS = 24 * 60 * 60 * 1000;
  function retentionDays(u) {
    if (!u || !isPaid(u)) return 0;
    if (Number.isInteger(u.customQuota) || Number.isInteger(u.customCaregivers)) return 1095;
    return tierOf(u) === 'plus' ? 365 : 30;
  }
  function familyOwnerId(d, userId) {
    const u = d.users[userId] || {};
    return u.boundBy || userId;
  }
  function pruneRecords(d) {
    const now = Date.now();
    let changed = false;
    for (const [id, r] of Object.entries(d.translationRecords || {})) {
      if (!r.expiresAt || r.expiresAt <= now) { delete d.translationRecords[id]; changed = true; }
    }
    return changed;
  }
  function recordTranslation(userId, { direction, lang, sourceText, translatedText, audioUrl } = {}) {
    if (!userId || !translatedText) return { ok: false, stored: false };
    const d = load();
    d.translationRecords = d.translationRecords || {};
    pruneRecords(d);
    const days = retentionDays(d.users[userId]);
    if (!days) { save(d); return { ok: true, stored: false }; }
    let id;
    do { id = crypto.randomBytes(12).toString('hex'); } while (d.translationRecords[id]);
    const now = Date.now();
    d.translationRecords[id] = {
      id, userId, ownerId: familyOwnerId(d, userId),
      direction: direction === 'reverse' ? 'reverse' : 'elder',
      lang: String(lang || '').slice(0, 10),
      sourceText: String(sourceText || '').slice(0, 1000),
      translatedText: String(translatedText).slice(0, 1000),
      audioUrl: typeof audioUrl === 'string' && /^\/(media|recordings)\//.test(audioUrl) ? audioUrl : null,
      createdAt: now, expiresAt: now + days * DAY_MS
    };
    save(d);
    return { ok: true, stored: true, id };
  }
  function history(userId) {
    if (!userId) return [];
    const d = load();
    d.translationRecords = d.translationRecords || {};
    if (pruneRecords(d)) save(d);
    const u = d.users[userId] || {};
    const isCaregiver = Boolean(u.boundBy);
    return Object.values(d.translationRecords)
      .filter(r => isCaregiver ? r.userId === userId : r.ownerId === userId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 100)
      .map(r => ({ ...r }));
  }

  // Plus（含機構自訂）常用句收藏：同一家庭共用，播放不扣句數
  // （前端直接播收藏的音檔，不走 /api/convert）。
  function favoritesAllowed(d, userId) {
    const owner = d.users[familyOwnerId(d, userId)] || {};
    return isPaid(owner) && (tierOf(owner) === 'plus'
      || Number.isInteger(owner.customQuota) || Number.isInteger(owner.customCaregivers));
  }
  const plusOnly = { ok: false, status: 403, error: '常用句收藏是 Plus 功能，升級 Plus 後即可使用' };
  function listFavorites(userId) {
    if (!userId) return { ok: false, status: 401, error: '請在 LINE 裡開啟再使用' };
    const d = load();
    if (!favoritesAllowed(d, userId)) return plusOnly;
    const ownerId = familyOwnerId(d, userId);
    return {
      ok: true,
      favorites: Object.values(d.favorites || {})
        .filter(f => f.ownerId === ownerId)
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(f => ({ ...f }))
    };
  }
  function addFavorite(userId, { direction, lang, sourceText, translatedText, audioUrl } = {}) {
    if (!userId) return { ok: false, status: 401, error: '請在 LINE 裡開啟再使用' };
    const d = load();
    if (!favoritesAllowed(d, userId)) return plusOnly;
    const text = String(translatedText || '').trim().slice(0, 1000);
    if (!text) return { ok: false, status: 400, error: '缺少要收藏的句子' };
    d.favorites = d.favorites || {};
    const ownerId = familyOwnerId(d, userId);
    const existing = Object.values(d.favorites).find(f => f.ownerId === ownerId && f.translatedText === text);
    if (existing) return { ok: true, favorite: { ...existing }, duplicate: true };
    if (Object.values(d.favorites).filter(f => f.ownerId === ownerId).length >= 100) {
      return { ok: false, status: 400, error: '收藏已達 100 句上限，請先刪除不常用的' };
    }
    let id;
    do { id = crypto.randomBytes(12).toString('hex'); } while (d.favorites[id]);
    const favorite = {
      id, ownerId, createdBy: userId,
      direction: direction === 'reverse' ? 'reverse' : 'elder',
      lang: String(lang || '').slice(0, 10),
      sourceText: String(sourceText || '').slice(0, 1000),
      translatedText: text,
      audioUrl: typeof audioUrl === 'string' && /^\/(media|recordings)\//.test(audioUrl) ? audioUrl : null,
      createdAt: Date.now()
    };
    d.favorites[id] = favorite;
    save(d);
    return { ok: true, favorite: { ...favorite } };
  }
  function deleteFavorite(userId, id) {
    if (!userId) return { ok: false, status: 401, error: '請在 LINE 裡開啟再使用' };
    const d = load();
    if (!favoritesAllowed(d, userId)) return plusOnly;
    const favorite = (d.favorites || {})[String(id || '')];
    if (!favorite || favorite.ownerId !== familyOwnerId(d, userId)) {
      return { ok: false, status: 404, error: '找不到這句收藏' };
    }
    delete d.favorites[favorite.id];
    save(d);
    return { ok: true };
  }

  // 備份匯出：完整快照但移除 session 與管理員密碼雜湊，
  // 不含任何環境變數金鑰（金鑰本來就不在快照裡）。
  function exportBackup() {
    const d = structuredClone(load());
    delete d.adminSessions;
    for (const u of Object.values(d.adminUsers || {})) delete u.passwordHash;
    return d;
  }


  // 仍被翻譯紀錄/收藏引用的產生音檔（清理排程跳過這些檔案）。
  function referencedAudioFiles() {
    const d = load();
    const names = new Set();
    for (const r of [...Object.values(d.translationRecords || {}), ...Object.values(d.favorites || {})]) {
      const match = /^\/media\/([^/]+)$/.exec(r.audioUrl || '');
      if (match) names.add(match[1]);
    }
    return names;
  }

  return {
    status, consume, refund, referencedAudioFiles, redeem, createInvite, members, unbind, activatePaid, markCancelled,
    adminCreateCodes, adminListCodes, adminDeleteCode, adminListUsers, adminActivate, adminDisable,
    adminHasUsers, adminListAdminUsers, adminCreateUser, adminUpdateUser,
    adminLogin, adminSession, adminLogout,
    submitInstitutionInquiry, adminListInquiries, adminUpdateInquiry,
    recordTranslation, history, listFavorites, addFavorite, deleteFavorite, exportBackup,
    init,
    flush: () => writeQueue
  };
}
