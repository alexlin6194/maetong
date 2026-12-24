// MySQL 儲存層（選用）。
//
// 未設定 DB_NAME / DB_USER / DB_PASSWORD 時完全停用，訂閱與訂單
// 維持原本的 JSON 檔案行為；設定後啟動時建表、載入快照，
// 之後每次 mutation 非同步 write-through 到 MySQL（佇列依序執行，
// 失敗只記錄 console.error，不中斷服務，JSON 仍保留為備援）。
//
// 快照格式與 JSON 檔相同：
//   subscriptions: { users, usedCodes, dynamicCodes, adminCodes, adminUsers, adminSessions, institutionInquiries, translationRecords, favorites }
//   orders:        { orders: {} }

export function dbConfigFromEnv(env = process.env) {
  const name = env.DB_NAME || '';
  const user = env.DB_USER || '';
  const password = env.DB_PASSWORD || '';
  return {
    enabled: Boolean(name && user && password),
    host: env.DB_HOST || 'localhost',
    port: Number(env.DB_PORT) || 3306,
    name,
    user,
    password
  };
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    user_id VARCHAR(64) NOT NULL PRIMARY KEY,
    plan VARCHAR(32) NULL,
    tier VARCHAR(32) NULL,
    role VARCHAR(32) NULL,
    bound_by VARCHAR(64) NULL,
    expires_at BIGINT NULL,
    month VARCHAR(7) NULL,
    used INT NOT NULL DEFAULT 0,
    trial_used INT NOT NULL DEFAULT 0,
    trial_started_at BIGINT NULL,
    trial_ends_at BIGINT NULL,
    auto_renew TINYINT(1) NOT NULL DEFAULT 0,
    cancelled_at BIGINT NULL,
    custom_quota INT NULL,
    custom_caregivers INT NULL,
    extra JSON NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS used_codes (
    code VARCHAR(64) NOT NULL PRIMARY KEY,
    user_id VARCHAR(64) NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS dynamic_codes (
    code VARCHAR(64) NOT NULL PRIMARY KEY,
    owner VARCHAR(64) NOT NULL,
    created_at BIGINT NULL,
    expires_at BIGINT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS admin_codes (
    code VARCHAR(64) NOT NULL PRIMARY KEY,
    tier VARCHAR(32) NULL,
    days INT NULL,
    note VARCHAR(200) NULL,
    quota INT NULL,
    caregivers INT NULL,
    created_at BIGINT NULL,
    used_by VARCHAR(64) NULL,
    used_at BIGINT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS admin_users (
    username VARCHAR(32) NOT NULL PRIMARY KEY,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(32) NOT NULL,
    enabled TINYINT(1) NOT NULL DEFAULT 1,
    created_at BIGINT NULL,
    last_login_at BIGINT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS admin_sessions (
    token_hash CHAR(64) NOT NULL PRIMARY KEY,
    username VARCHAR(32) NOT NULL,
    created_at BIGINT NULL,
    expires_at BIGINT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS institution_inquiries (
    id VARCHAR(64) NOT NULL PRIMARY KEY,
    company VARCHAR(100) NOT NULL,
    ubn VARCHAR(8) NULL,
    contact VARCHAR(50) NOT NULL,
    phone VARCHAR(50) NOT NULL,
    email VARCHAR(254) NULL,
    households INT NULL,
    message TEXT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'new',
    created_at BIGINT NULL,
    handled_at BIGINT NULL,
    handled_by VARCHAR(64) NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS translation_records (
    id VARCHAR(64) NOT NULL PRIMARY KEY,
    user_id VARCHAR(64) NOT NULL,
    owner_id VARCHAR(64) NOT NULL,
    direction VARCHAR(16) NULL,
    lang VARCHAR(10) NULL,
    source_text TEXT NULL,
    translated_text TEXT NULL,
    audio_url VARCHAR(255) NULL,
    created_at BIGINT NULL,
    expires_at BIGINT NULL,
    INDEX idx_owner_created (owner_id, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS favorites (
    id VARCHAR(64) NOT NULL PRIMARY KEY,
    owner_id VARCHAR(64) NOT NULL,
    created_by VARCHAR(64) NULL,
    direction VARCHAR(16) NULL,
    lang VARCHAR(10) NULL,
    source_text TEXT NULL,
    translated_text TEXT NULL,
    audio_url VARCHAR(255) NULL,
    created_at BIGINT NULL,
    INDEX idx_owner (owner_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS orders (
    mer_order_no VARCHAR(64) NOT NULL PRIMARY KEY,
    user_id VARCHAR(64) NULL,
    status VARCHAR(32) NULL,
    created_at BIGINT NULL,
    data JSON NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
];

// 已部署主機的舊表不會因 CREATE TABLE IF NOT EXISTS 補上新欄位。
// 啟動時先查 INFORMATION_SCHEMA，缺欄位才 ALTER；不使用
// ADD COLUMN IF NOT EXISTS，因為該語法並非所有 MySQL 版本都支援。
const COLUMN_MIGRATIONS = [
  ['users', 'custom_quota', 'INT NULL'],
  ['users', 'custom_caregivers', 'INT NULL'],
  ['admin_codes', 'quota', 'INT NULL'],
  ['admin_codes', 'caregivers', 'INT NULL']
];

// users 表有專欄的欄位；其餘未知欄位放 extra JSON，搬移不遺失資料。
const USER_COLUMNS = {
  plan: 'plan',
  tier: 'tier',
  role: 'role',
  boundBy: 'bound_by',
  expiresAt: 'expires_at',
  month: 'month',
  used: 'used',
  trialUsed: 'trial_used',
  trialStartedAt: 'trial_started_at',
  trialEndsAt: 'trial_ends_at',
  autoRenew: 'auto_renew',
  cancelledAt: 'cancelled_at',
  customQuota: 'custom_quota',
  customCaregivers: 'custom_caregivers'
};

export function userToRow(userId, u = {}) {
  const row = { user_id: userId };
  const extra = {};
  for (const [key, value] of Object.entries(u)) {
    const column = USER_COLUMNS[key];
    if (!column) {
      extra[key] = value;
    } else if (key === 'autoRenew') {
      row[column] = value ? 1 : 0;
    } else {
      row[column] = value ?? null;
    }
  }
  row.extra = Object.keys(extra).length ? JSON.stringify(extra) : null;
  return row;
}

export function rowToUser(row) {
  const u = {};
  for (const [key, column] of Object.entries(USER_COLUMNS)) {
    const value = row[column];
    if (value === null || value === undefined) continue;
    u[key] = key === 'autoRenew' ? Boolean(value) : value;
  }
  const extra = typeof row.extra === 'string' ? JSON.parse(row.extra) : row.extra;
  return { ...extra, ...u };
}

export function snapshotIsEmpty(snapshot) {
  if (!snapshot) return true;
  return !Object.keys(snapshot.users || {}).length
    && !Object.keys(snapshot.usedCodes || {}).length
    && !Object.keys(snapshot.dynamicCodes || {}).length
    && !Object.keys(snapshot.adminCodes || {}).length
    && !Object.keys(snapshot.adminUsers || {}).length
    && !Object.keys(snapshot.institutionInquiries || {}).length
    && !Object.keys(snapshot.translationRecords || {}).length
    && !Object.keys(snapshot.favorites || {}).length;
}

// pool 可注入（測試用假 adapter）；正式環境在 init() 時才動態載入
// mysql2/promise，未啟用 DB 時完全不碰這個套件。
const TABLE_NAMES = SCHEMA.map(sql => /CREATE TABLE IF NOT EXISTS (\w+)/.exec(sql)[1]);

export function createDatabase({ env = process.env, pool = null } = {}) {
  const config = dbConfigFromEnv(env);
  const enabled = Boolean(pool) || config.enabled;
  let initPromise = null;
  let queue = Promise.resolve();
  // 上次成功寫入的快照（差異 upsert 用）；null 表示未知，
  // 第一次寫入走全量取代，之後只寫變更列。
  let lastSubscriptions = null;
  let lastOrders = null;
  // 連線診斷狀態（後台 /api/admin/db-status 顯示用）。
  // 絕不記錄密碼：錯誤訊息寫入前先去除密碼字串。
  const state = {
    connected: false,
    tables: [],
    lastError: null,
    lastWriteAt: null,
    lastWriteError: null
  };

  function sanitizeError(error) {
    let message = String(error?.message || error || '未知錯誤');
    if (config.password) message = message.split(config.password).join('***');
    return message.replace(/password\s*=\s*\S+/gi, 'password=***');
  }

  function status() {
    return {
      configured: config.enabled,
      connected: state.connected,
      host: config.host,
      name: config.name,
      user: config.user,
      tables: [...state.tables],
      lastError: state.lastError,
      lastWriteAt: state.lastWriteAt,
      lastWriteError: state.lastWriteError
    };
  }

  async function getPool() {
    if (!pool) {
      const mysql = await import('mysql2/promise');
      pool = mysql.createPool({
        host: config.host,
        port: config.port,
        database: config.name,
        user: config.user,
        password: config.password,
        waitForConnections: true,
        connectionLimit: 4,
        charset: 'utf8mb4'
      });
    }
    return pool;
  }

  function init() {
    if (!enabled) return Promise.resolve({ enabled: false });
    if (!initPromise) {
      initPromise = (async () => {
        try {
          const p = await getPool();
          for (const sql of SCHEMA) await p.query(sql);
          for (const [table, column, definition] of COLUMN_MIGRATIONS) {
            const [rows] = await p.query(
              `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
               WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
              [table, column]
            );
            if (!rows?.length) {
              await p.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
            }
          }
          const [tableRows] = await p.query('SHOW TABLES');
          const actual = (tableRows || [])
            .map(row => Object.values(row)[0])
            .filter(name => TABLE_NAMES.includes(name));
          state.connected = true;
          state.tables = actual.length ? actual : [...TABLE_NAMES];
          state.lastError = null;
          return { enabled: true };
        } catch (error) {
          state.connected = false;
          state.tables = [];
          state.lastError = sanitizeError(error);
          console.error(
            `[db] MySQL 連線/初始化失敗（host=${config.host} db=${config.name} user=${config.user}，改用 JSON 備援）：`,
            state.lastError
          );
          throw error;
        }
      })();
      // 初始化失敗不快取，讓後續呼叫有機會重試。
      initPromise.catch(() => { initPromise = null; });
    }
    return initPromise;
  }

  // 寫入佇列：依序執行、失敗只記錄，不讓呼叫端（同步 store）受影響。
  function enqueue(label, work) {
    queue = queue.then(work).then(() => {
      state.lastWriteAt = Date.now();
      state.lastWriteError = null;
    }).catch(error => {
      state.lastWriteError = sanitizeError(error);
      console.error(`[db] ${label} 寫入 MySQL 失敗（JSON 備援仍在）：`, state.lastWriteError);
    });
    return queue;
  }

  async function replaceAll(statements) {
    const p = await getPool();
    const conn = await p.getConnection();
    try {
      await conn.beginTransaction();
      for (const [sql, params] of statements) await conn.query(sql, params);
      await conn.commit();
    } catch (error) {
      await conn.rollback().catch(() => {});
      throw error;
    } finally {
      conn.release();
    }
  }

  async function loadSubscriptions() {
    const p = await getPool();
    const [userRows] = await p.query('SELECT * FROM users');
    const [usedRows] = await p.query('SELECT code, user_id FROM used_codes');
    const [dynRows] = await p.query('SELECT code, owner, created_at, expires_at FROM dynamic_codes');
    const [adminRows] = await p.query('SELECT code, tier, days, note, quota, caregivers, created_at, used_by, used_at FROM admin_codes');
    const snapshot = { users: {}, usedCodes: {}, dynamicCodes: {}, adminCodes: {}, adminUsers: {}, adminSessions: {}, institutionInquiries: {}, translationRecords: {}, favorites: {} };
    for (const row of userRows) snapshot.users[row.user_id] = rowToUser(row);
    for (const row of usedRows) snapshot.usedCodes[row.code] = row.user_id;
    for (const row of dynRows) {
      snapshot.dynamicCodes[row.code] = {
        owner: row.owner,
        createdAt: row.created_at,
        expiresAt: row.expires_at
      };
    }
    for (const row of adminRows) {
      snapshot.adminCodes[row.code] = {
        tier: row.tier,
        days: row.days,
        note: row.note || '',
        quota: row.quota ?? null,
        caregivers: row.caregivers ?? null,
        createdAt: row.created_at,
        usedBy: row.used_by,
        usedAt: row.used_at
      };
    }
    const [adminUserRows] = await p.query(
      'SELECT username, password_hash, role, enabled, created_at, last_login_at FROM admin_users');
    for (const row of adminUserRows) {
      snapshot.adminUsers[String(row.username).toLowerCase()] = {
        username: row.username,
        passwordHash: row.password_hash,
        role: row.role,
        enabled: Boolean(row.enabled),
        createdAt: row.created_at,
        lastLoginAt: row.last_login_at
      };
    }
    const [inquiryRows] = await p.query(
      'SELECT id, company, ubn, contact, phone, email, households, message, status, created_at, handled_at, handled_by FROM institution_inquiries');
    for (const row of inquiryRows) {
      snapshot.institutionInquiries[row.id] = {
        id: row.id, company: row.company, ubn: row.ubn ?? null,
        contact: row.contact, phone: row.phone, email: row.email ?? null,
        households: row.households ?? null, message: row.message || '',
        status: row.status || 'new', createdAt: row.created_at,
        handledAt: row.handled_at ?? null, handledBy: row.handled_by ?? null
      };
    }
    const [sessionRows] = await p.query(
      'SELECT token_hash, username, created_at, expires_at FROM admin_sessions');
    for (const row of sessionRows) {
      snapshot.adminSessions[row.token_hash] = {
        username: row.username, createdAt: row.created_at, expiresAt: row.expires_at
      };
    }
    const [recordRows] = await p.query(
      'SELECT id, user_id, owner_id, direction, lang, source_text, translated_text, audio_url, created_at, expires_at FROM translation_records');
    for (const row of recordRows) {
      snapshot.translationRecords[row.id] = {
        id: row.id, userId: row.user_id, ownerId: row.owner_id,
        direction: row.direction || 'elder', lang: row.lang || '',
        sourceText: row.source_text || '', translatedText: row.translated_text || '',
        audioUrl: row.audio_url ?? null, createdAt: row.created_at, expiresAt: row.expires_at
      };
    }
    const [favoriteRows] = await p.query(
      'SELECT id, owner_id, created_by, direction, lang, source_text, translated_text, audio_url, created_at FROM favorites');
    for (const row of favoriteRows) {
      snapshot.favorites[row.id] = {
        id: row.id, ownerId: row.owner_id, createdBy: row.created_by,
        direction: row.direction || 'elder', lang: row.lang || '',
        sourceText: row.source_text || '', translatedText: row.translated_text || '',
        audioUrl: row.audio_url ?? null, createdAt: row.created_at
      };
    }
    lastSubscriptions = structuredClone(snapshot);
    return snapshot;
  }

  // 把快照拆成各表列 Map（pk -> {columns, values}），供差異比對。
  function subscriptionTables(data) {
    const tables = {
      users: new Map(), used_codes: new Map(), dynamic_codes: new Map(),
      admin_codes: new Map(), admin_users: new Map(), admin_sessions: new Map(),
      institution_inquiries: new Map(), translation_records: new Map(), favorites: new Map()
    };
    const put = (table, pk, row) => tables[table].set(String(pk), row);
    for (const [userId, u] of Object.entries(data.users || {})) put('users', userId, userToRow(userId, u));
    for (const [code, userId] of Object.entries(data.usedCodes || {})) {
      put('used_codes', code, { code, user_id: userId });
    }
    for (const [code, dyn] of Object.entries(data.dynamicCodes || {})) {
      put('dynamic_codes', code, { code, owner: dyn.owner, created_at: dyn.createdAt ?? null, expires_at: dyn.expiresAt ?? null });
    }
    for (const [code, r] of Object.entries(data.adminCodes || {})) {
      put('admin_codes', code, { code, tier: r.tier ?? null, days: r.days ?? null, note: r.note || '', quota: r.quota ?? null, caregivers: r.caregivers ?? null, created_at: r.createdAt ?? null, used_by: r.usedBy ?? null, used_at: r.usedAt ?? null });
    }
    for (const r of Object.values(data.adminUsers || {})) {
      put('admin_users', r.username, { username: r.username, password_hash: r.passwordHash, role: r.role, enabled: r.enabled === false ? 0 : 1, created_at: r.createdAt ?? null, last_login_at: r.lastLoginAt ?? null });
    }
    for (const [tokenHash, session] of Object.entries(data.adminSessions || {})) {
      put('admin_sessions', tokenHash, { token_hash: tokenHash, username: session.username, created_at: session.createdAt ?? null, expires_at: session.expiresAt ?? null });
    }
    for (const r of Object.values(data.institutionInquiries || {})) {
      put('institution_inquiries', r.id, { id: r.id, company: r.company, ubn: r.ubn ?? null, contact: r.contact, phone: r.phone, email: r.email ?? null, households: r.households ?? null, message: r.message || '', status: r.status || 'new', created_at: r.createdAt ?? null, handled_at: r.handledAt ?? null, handled_by: r.handledBy ?? null });
    }
    for (const r of Object.values(data.translationRecords || {})) {
      put('translation_records', r.id, { id: r.id, user_id: r.userId, owner_id: r.ownerId, direction: r.direction || 'elder', lang: r.lang || '', source_text: r.sourceText || '', translated_text: r.translatedText || '', audio_url: r.audioUrl ?? null, created_at: r.createdAt ?? null, expires_at: r.expiresAt ?? null });
    }
    for (const r of Object.values(data.favorites || {})) {
      put('favorites', r.id, { id: r.id, owner_id: r.ownerId, created_by: r.createdBy ?? null, direction: r.direction || 'elder', lang: r.lang || '', source_text: r.sourceText || '', translated_text: r.translatedText || '', audio_url: r.audioUrl ?? null, created_at: r.createdAt ?? null });
    }
    return tables;
  }

  const TABLE_PK = {
    users: 'user_id', used_codes: 'code', dynamic_codes: 'code',
    admin_codes: 'code', admin_users: 'username', admin_sessions: 'token_hash',
    institution_inquiries: 'id', translation_records: 'id', favorites: 'id',
    orders: 'mer_order_no'
  };

  // 差異寫入：與上次成功快照比對，只 upsert 新增/變更列、
  // delete 已移除列；上次未知（首次）才全表取代。
  // users 列欄位集合可能因 extra 不同而異，upsert 前補齊 null 欄位
  // 讓同一表所有列欄位一致，避免舊欄位殘留。
  function diffStatements(nextTables, prevTables) {
    const statements = [];
    for (const [table, rows] of Object.entries(nextTables)) {
      const prev = prevTables?.[table];
      if (!prevTables) statements.push([`DELETE FROM ${table}`]);
      else {
        for (const pk of prev.keys()) {
          if (!rows.has(pk)) statements.push([`DELETE FROM ${table} WHERE ${TABLE_PK[table]} = ?`, [pk]]);
        }
      }
      const allColumns = new Set();
      for (const row of rows.values()) Object.keys(row).forEach(c => allColumns.add(c));
      if (prev) for (const row of prev.values()) Object.keys(row).forEach(c => allColumns.add(c));
      const columns = [...allColumns];
      if (!columns.length) continue;
      const updates = columns.filter(c => c !== TABLE_PK[table])
        .map(c => `${c} = VALUES(${c})`).join(', ');
      for (const [pk, row] of rows) {
        const normalized = Object.fromEntries(columns.map(c => [c, row[c] ?? null]));
        const prevRow = prev?.get(pk);
        const prevNormalized = prevRow
          ? Object.fromEntries(columns.map(c => [c, prevRow[c] ?? null])) : null;
        if (prevNormalized && JSON.stringify(prevNormalized) === JSON.stringify(normalized)) continue;
        statements.push([
          `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`
          + (updates ? ` ON DUPLICATE KEY UPDATE ${updates}` : ''),
          columns.map(c => normalized[c])
        ]);
      }
    }
    return statements;
  }

  function saveSubscriptions(snapshot) {
    if (!enabled) return Promise.resolve();
    const data = structuredClone(snapshot);
    return enqueue('subscriptions', async () => {
      const next = subscriptionTables(data);
      const prev = lastSubscriptions ? subscriptionTables(lastSubscriptions) : null;
      const statements = diffStatements(next, prev);
      if (statements.length) await replaceAll(statements);
      // 成功後才更新基準；失敗時下次快照差異會包含這次變更。
      lastSubscriptions = data;
    });
  }

  async function loadOrders() {
    const p = await getPool();
    const [rows] = await p.query('SELECT mer_order_no, data FROM orders');
    const orders = {};
    for (const row of rows) {
      orders[row.mer_order_no] = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
    }
    lastOrders = structuredClone({ orders });
    return { orders };
  }

  function saveOrders(snapshot) {
    if (!enabled) return Promise.resolve();
    const data = structuredClone(snapshot);
    return enqueue('orders', async () => {
      const toTables = d => ({
        orders: new Map(Object.values(d.orders || {}).map(order => [
          String(order.merOrderNo),
          {
            mer_order_no: order.merOrderNo, user_id: order.userId ?? null,
            status: order.status ?? null, created_at: order.createdAt ?? null,
            data: JSON.stringify(order)
          }
        ]))
      });
      const statements = diffStatements(toTables(data), lastOrders ? toTables(lastOrders) : null);
      if (statements.length) await replaceAll(statements);
      lastOrders = data;
    });
  }

  async function trackedLoad(label, load) {
    try {
      return await load();
    } catch (error) {
      state.connected = false;
      state.lastError = sanitizeError(error);
      console.error(`[db] ${label} 從 MySQL 載入失敗（改用 JSON 備援）：`, state.lastError);
      throw error;
    }
  }

  return {
    enabled,
    init,
    status,
    loadSubscriptions: () => trackedLoad('subscriptions', loadSubscriptions),
    saveSubscriptions,
    loadOrders: () => trackedLoad('orders', loadOrders),
    saveOrders,
    flush: () => queue,
    async close() {
      await queue;
      if (pool?.end) await pool.end();
    }
  };
}
