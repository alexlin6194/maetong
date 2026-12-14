import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const FAMILY_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export function createStore(rootDir) {
  const file = path.join(rootDir, 'data', 'subscriptions.json');
  const codesFile = path.join(rootDir, 'config', 'invite-codes.json');

  const load = () => {
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      return { users: {}, usedCodes: {}, dynamicCodes: {}, ...d };
    } catch {
      return { users: {}, usedCodes: {}, dynamicCodes: {} };
    }
  };
  const save = d => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(d, null, 2));
  };
  const month = () => new Date().toISOString().slice(0, 7);
  const staticCodes = () => {
    try {
      return JSON.parse(fs.readFileSync(codesFile, 'utf8')).codes || [];
    } catch {
      return [];
    }
  };

  function status(userId) {
    const d = load();
    const u = d.users[userId] || {};
    const paid = u.plan === 'family' && u.expiresAt > Date.now();
    const quota = paid ? 600 : 30;
    const used = u.month === month() ? u.used || 0 : 0;
    return {
      plan: paid ? 'family' : 'free',
      quota,
      used,
      remaining: Math.max(0, quota - used),
      expiresAt: u.expiresAt || null,
      role: u.role || (u.boundBy ? 'caregiver' : 'owner')
    };
  }

  function consume(userId) {
    // No verified identity, no paid-API usage. Anonymous requests must not
    // bypass the monthly quota.
    if (!userId) return { ok: false, error: '請在 LINE 裡開啟再使用', ...status('anonymous') };
    const s = status(userId);
    if (s.remaining <= 0) return { ok: false, ...s };
    const d = load();
    const u = d.users[userId] || {};
    if (u.month !== month()) { u.month = month(); u.used = 0; }
    u.used = (u.used || 0) + 1;
    d.users[userId] = u;
    save(d);
    return { ok: true, ...status(userId) };
  }

  function redeem(userId, code) {
    code = String(code || '').trim().toUpperCase();
    if (!userId) return { ok: false, error: '請在 LINE 裡開啟再綁定' };
    const d = load();
    const dyn = d.dynamicCodes[code];
    if (!staticCodes().includes(code) && !dyn) return { ok: false, error: '邀請碼不正確' };
    if (dyn) {
      const expiresAt = dyn.expiresAt || (dyn.createdAt || 0) + INVITE_TTL_MS;
      if (expiresAt <= Date.now()) return { ok: false, error: '這組邀請碼已過期，請家長重新產生 QR Code' };
      if (d.usedCodes[code]) return { ok: false, error: '這組邀請碼已使用過，請家長重新產生 QR Code' };
    } else if (d.usedCodes[code] && d.usedCodes[code] !== userId) {
      return { ok: false, error: '這組邀請碼已被使用' };
    }
    d.usedCodes[code] = userId;
    const u = d.users[userId] || {};
    u.plan = 'family';
    if (dyn) { u.boundBy = dyn.owner; u.role = 'caregiver'; }
    u.expiresAt = Date.now() + FAMILY_TTL_MS;
    d.users[userId] = u;
    save(d);
    return { ok: true, ...status(userId) };
  }

  function createInvite(userId) {
    if (!userId) return { ok: false, error: '請在 LINE 裡開啟' };
    if (status(userId).plan !== 'family') {
      return { ok: false, error: '先綁定家庭方案，才能產生給看護的 QR Code' };
    }
    const d = load();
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
    save(d);
    return { ok: true };
  }

  return { status, consume, redeem, createInvite, members, unbind };
}
