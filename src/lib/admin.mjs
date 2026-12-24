// 管理後台 API（機構批次邀請碼、用戶清單、手動開通/停用、管理人員）。
//
// 認證兩種：
// 1. 管理人員帳號密碼登入（POST /api/admin/login）取得 session token
//    （8 小時），後續請求帶 Authorization: Bearer <token>。
// 2. 環境變數 ADMIN_TOKEN（header x-admin-token）具 owner 最高權限，
//    作為 bootstrap：尚未建立任何管理人員時，用它登入後台建立第一個
//    owner。兩者皆未設定/不存在時後台完全停用（404）。
//
// 權限：owner 全部（含管理人員管理）；admin 可產生邀請碼、開通/停用
// 用戶、看清單；support 只能看用戶清單（唯讀）。不足回 403。
// 登入與 token 驗證失敗有 per-IP rate limit；API 不回傳 password_hash
// 或任何金鑰。
import crypto from 'node:crypto';
import { APP_VERSION } from './version.mjs';

const ROLE_RANK = { support: 1, admin: 2, owner: 3 };

export function adminTokenMatches(provided, expected) {
  if (!expected || !provided) return false;
  const a = crypto.createHash('sha256').update(String(provided)).digest();
  const b = crypto.createHash('sha256').update(String(expected)).digest();
  return crypto.timingSafeEqual(a, b);
}

// 回傳 async handler(request, response, url) => boolean（是否已處理）。
// json / readBody / rateLimited 由 server.mjs 注入，方便測試。
export function createAdminHandler({ store, token, json, readBody, rateLimited, db = null, billing = null }) {
  const enabled = () => Boolean(token) || store.adminHasUsers();

  async function readJson(request) {
    const body = await readBody(request, 65536);
    return JSON.parse(body.toString('utf8') || '{}');
  }

  function authenticate(request) {
    if (adminTokenMatches(request.headers['x-admin-token'], token)) {
      return { username: null, role: 'owner', via: 'admin-token' };
    }
    const match = /^Bearer\s+(.+)$/i.exec(request.headers.authorization || '');
    if (match) {
      const session = store.adminSession(match[1].trim());
      if (session) return { ...session, via: 'session', sessionToken: match[1].trim() };
    }
    return null;
  }

  function authFailed(request, response) {
    if (rateLimited && rateLimited(request, 'admin-auth', 10, 60 * 60 * 1000)) {
      json(response, 429, { error: '嘗試太多次，請稍後再試' });
    } else {
      json(response, 401, { error: '尚未登入或登入已過期' });
    }
    return true;
  }

  return async function handleAdmin(request, response, url) {
    if (!url.pathname.startsWith('/api/admin/')) return false;
    if (!enabled()) {
      json(response, 404, { error: '找不到路由' });
      return true;
    }
    try {
      // 登入不需既有認證，但失敗要 rate limit。
      if (request.method === 'POST' && url.pathname === '/api/admin/login') {
        const data = await readJson(request);
        const r = store.adminLogin(data.username, data.password);
        if (!r.ok) {
          if (rateLimited && rateLimited(request, 'admin-login', 10, 60 * 60 * 1000)) {
            json(response, 429, { error: '嘗試太多次，請稍後再試' });
          } else {
            json(response, 401, r);
          }
          return true;
        }
        json(response, 200, r);
        return true;
      }

      const auth = authenticate(request);
      if (!auth) return authFailed(request, response);
      const requireRole = minimum => {
        if ((ROLE_RANK[auth.role] || 0) >= ROLE_RANK[minimum]) return true;
        json(response, 403, { error: '權限不足' });
        return false;
      };

      if (request.method === 'GET' && url.pathname === '/api/admin/me') {
        json(response, 200, { ok: true, username: auth.username, role: auth.role, via: auth.via, version: APP_VERSION });
        return true;
      }
      if (request.method === 'POST' && url.pathname === '/api/admin/logout') {
        if (auth.sessionToken) store.adminLogout(auth.sessionToken);
        json(response, 200, { ok: true });
        return true;
      }
      // 資料庫連線診斷：owner/admin 可看（support 403）。
      // 只回傳 host/db/user 與狀態，不含密碼或連線字串。
      if (request.method === 'GET' && url.pathname === '/api/admin/db-status') {
        if (!requireRole('admin')) return true;
        const dbStatus = db?.status ? db.status() : {
          configured: false, connected: false, host: null, name: null, user: null,
          tables: [], lastError: null, lastWriteAt: null, lastWriteError: null
        };
        json(response, 200, { ok: true, db: dbStatus });
        return true;
      }
      if (request.method === 'GET' && url.pathname === '/api/admin/inquiries') {
        if (!requireRole('support')) return true;
        json(response, 200, { ok: true, inquiries: store.adminListInquiries() });
        return true;
      }
      if (request.method === 'POST' && url.pathname === '/api/admin/inquiries/update') {
        if (!requireRole('admin')) return true;
        const r = store.adminUpdateInquiry(await readJson(request), auth.username || 'ADMIN_TOKEN');
        json(response, r.ok ? 200 : 400, r);
        return true;
      }
      if (request.method === 'GET' && url.pathname === '/api/admin/users') {
        if (!requireRole('support')) return true;
        json(response, 200, { ok: true, users: store.adminListUsers() });
        return true;
      }
      if (request.method === 'GET' && url.pathname === '/api/admin/codes') {
        if (!requireRole('support')) return true;
        json(response, 200, { ok: true, codes: store.adminListCodes() });
        return true;
      }
      if (request.method === 'POST' && url.pathname === '/api/admin/codes') {
        if (!requireRole('admin')) return true;
        const r = store.adminCreateCodes(await readJson(request));
        json(response, r.ok ? 200 : 400, r);
        return true;
      }
      if (request.method === 'POST' && url.pathname === '/api/admin/codes/delete') {
        if (!requireRole('admin')) return true;
        const data = await readJson(request);
        const r = store.adminDeleteCode(data.code);
        json(response, r.ok ? 200 : (r.status || 400), r);
        return true;
      }
      if (request.method === 'POST' && url.pathname === '/api/admin/activate') {
        if (!requireRole('admin')) return true;
        const data = await readJson(request);
        const r = store.adminActivate(data.userId, data.tier, data.days, { quota: data.quota, caregivers: data.caregivers });
        json(response, r.ok ? 200 : 400, r);
        return true;
      }
      if (request.method === 'POST' && url.pathname === '/api/admin/disable') {
        if (!requireRole('admin')) return true;
        const data = await readJson(request);
        const r = store.adminDisable(data.userId);
        json(response, r.ok ? 200 : 400, r);
        return true;
      }

      // 訂單/付款對帳：owner/admin 可看與處理（support 403）。
      if (request.method === 'GET' && url.pathname === '/api/admin/orders') {
        if (!requireRole('admin')) return true;
        json(response, 200, { ok: true, orders: billing ? billing.listOrders() : [] });
        return true;
      }
      if (request.method === 'POST' && url.pathname === '/api/admin/orders/update') {
        if (!requireRole('admin')) return true;
        if (!billing) { json(response, 503, { error: '訂單模組未啟用' }); return true; }
        const data = await readJson(request);
        const r = billing.markOrderHandled(data.merOrderNo, auth.username || 'ADMIN_TOKEN');
        json(response, r.ok ? 200 : (r.status || 400), r);
        return true;
      }
      if (request.method === 'POST' && url.pathname === '/api/admin/orders/mark-cancelled') {
        if (!requireRole('admin')) return true;
        if (!billing) { json(response, 503, { error: '訂單模組未啟用' }); return true; }
        const data = await readJson(request);
        const r = billing.markOrderCancelled(data.merOrderNo, auth.username || 'ADMIN_TOKEN');
        json(response, r.ok ? 200 : (r.status || 400), r);
        return true;
      }
      if (request.method === 'POST' && url.pathname === '/api/admin/orders/retry-invoice') {
        if (!requireRole('admin')) return true;
        if (!billing) { json(response, 503, { error: '訂單模組未啟用' }); return true; }
        const data = await readJson(request);
        const r = await billing.retryInvoice(data.merOrderNo);
        json(response, r.ok ? 200 : (r.status || 400), r);
        return true;
      }
      // 下載備份（owner only）：訂閱+訂單 JSON 快照，
      // 不含 session、管理員密碼雜湊或任何金鑰。
      if (request.method === 'GET' && url.pathname === '/api/admin/backup') {
        if (!requireRole('owner')) return true;
        const date = new Date().toISOString().slice(0, 10).replaceAll('-', '');
        const payload = {
          exportedAt: new Date().toISOString(),
          version: APP_VERSION,
          subscriptions: store.exportBackup(),
          orders: billing ? billing.exportBackup() : { orders: {} }
        };
        response.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-disposition': `attachment; filename="maetong-backup-${date}.json"`,
          'cache-control': 'no-store'
        });
        response.end(JSON.stringify(payload, null, 2));
        return true;
      }
      // 管理人員管理僅 owner。
      if (request.method === 'GET' && url.pathname === '/api/admin/admin-users') {
        if (!requireRole('owner')) return true;
        json(response, 200, { ok: true, adminUsers: store.adminListAdminUsers() });
        return true;
      }
      if (request.method === 'POST' && url.pathname === '/api/admin/admin-users') {
        if (!requireRole('owner')) return true;
        const r = store.adminCreateUser(await readJson(request));
        json(response, r.ok ? 200 : 400, r);
        return true;
      }
      if (request.method === 'POST' && url.pathname === '/api/admin/admin-users/update') {
        if (!requireRole('owner')) return true;
        const r = store.adminUpdateUser(await readJson(request));
        json(response, r.ok ? 200 : 400, r);
        return true;
      }
    } catch (error) {
      json(response, 400, { error: '請求格式不正確' });
      return true;
    }
    json(response, 404, { error: '找不到路由' });
    return true;
  };
}

// 公開機構洽詢送出：不需 LINE 登入，per-IP rate limit 防濫用。
// 成功只回 { ok: true }，不回傳任何個資。
export function createInstitutionInquiryHandler({ store, json, readBody, rateLimited }) {
  return async function handleInstitutionInquiry(request, response, url) {
    if (!(request.method === 'POST' && url.pathname === '/api/institution-inquiry')) return false;
    if (rateLimited && rateLimited(request, 'institution-inquiry', 5, 60 * 60 * 1000)) {
      json(response, 429, { error: '送出太頻繁，請稍後再試，或改用 LINE 洽詢' });
      return true;
    }
    try {
      const body = await readBody(request, 65536);
      const data = JSON.parse(body.toString('utf8') || '{}');
      const r = store.submitInstitutionInquiry(data);
      json(response, r.ok ? 200 : 400, r.ok ? { ok: true } : r);
    } catch {
      json(response, 400, { error: '請求格式不正確' });
    }
    return true;
  };
}
