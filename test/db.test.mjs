import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../src/lib/subscription.mjs';
import { createBilling } from '../src/lib/billing.mjs';
import { createDatabase, dbConfigFromEnv, userToRow, rowToUser } from '../src/lib/db.mjs';

function freshRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maetong-db-'));
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'invite-codes.json'),
    JSON.stringify({ codes: ['FAMILY-TESTCODE'] }));
  return root;
}

// 記憶體假 adapter，介面同 src/lib/db.mjs 的 createDatabase 回傳值。
function fakeDb({ subscriptions = null, orders = null } = {}) {
  return {
    enabled: true,
    subscriptions,
    orders,
    savedSubscriptions: [],
    savedOrders: [],
    async init() { return { enabled: true }; },
    async loadSubscriptions() {
      return structuredClone(this.subscriptions
        || { users: {}, usedCodes: {}, dynamicCodes: {} });
    },
    async saveSubscriptions(snapshot) {
      this.subscriptions = structuredClone(snapshot);
      this.savedSubscriptions.push(structuredClone(snapshot));
    },
    async loadOrders() {
      return structuredClone(this.orders || { orders: {} });
    },
    async saveOrders(snapshot) {
      this.orders = structuredClone(snapshot);
      this.savedOrders.push(structuredClone(snapshot));
    },
    async flush() {}
  };
}

test('db config disabled without name/user/password', () => {
  assert.equal(dbConfigFromEnv({}).enabled, false);
  assert.equal(dbConfigFromEnv({ DB_NAME: 'x', DB_USER: 'y' }).enabled, false);
  const config = dbConfigFromEnv({ DB_NAME: 'x', DB_USER: 'y', DB_PASSWORD: 'z' });
  assert.equal(config.enabled, true);
  assert.equal(config.host, 'localhost');
  assert.equal(config.port, 3306);
  assert.equal(createDatabase({ env: {} }).enabled, false);
  const status = createDatabase({ env: {} }).status();
  assert.equal(status.configured, false);
  assert.equal(status.connected, false);
  assert.deepEqual(status.tables, []);
  assert.equal(status.lastError, null);
});

test('db status records connection failure without leaking password', async () => {
  const pool = {
    async query() {
      throw new Error("Access denied for user 'itdctw_maetong' (using password: secret-pass-123)");
    }
  };
  const db = createDatabase({
    env: {
      DB_HOST: 'localhost', DB_NAME: 'itdctw_maetong',
      DB_USER: 'itdctw_maetong', DB_PASSWORD: 'secret-pass-123'
    },
    pool
  });
  const errors = [];
  const originalError = console.error;
  console.error = (...args) => errors.push(args.join(' '));
  try {
    await assert.rejects(() => db.init(), /Access denied/);
  } finally {
    console.error = originalError;
  }
  const status = db.status();
  assert.equal(status.configured, true);
  assert.equal(status.connected, false);
  assert.equal(status.host, 'localhost');
  assert.equal(status.name, 'itdctw_maetong');
  assert.equal(status.user, 'itdctw_maetong');
  assert.deepEqual(status.tables, []);
  assert.match(status.lastError, /Access denied/);
  assert.ok(!JSON.stringify(status).includes('secret-pass-123'));
  assert.ok(errors.some(line => line.includes('MySQL 連線/初始化失敗')));
  assert.ok(!errors.join('\n').includes('secret-pass-123'));
});

test('user row mapping roundtrip keeps unknown fields', () => {
  const user = {
    plan: 'family', tier: 'plus', role: 'caregiver', boundBy: 'Uowner',
    expiresAt: 1234567890, month: '2026-12', used: 7,
    trialUsed: 3, trialEndsAt: 999, autoRenew: true, cancelledAt: 555,
    customQuota: 300, customCaregivers: 3,
    futureField: 'keep-me'
  };
  const restored = rowToUser(userToRow('Ucaregiver', user));
  assert.deepEqual(restored, user);
});

test('store without db behaves as before (JSON only)', async () => {
  const root = freshRoot();
  const store = createStore(root);
  assert.deepEqual(await store.init(), { enabled: false });
  assert.equal(store.redeem('Uowner', 'FAMILY-TESTCODE').ok, true);
  assert.equal(store.status('Uowner').quota, 200);
  const onDisk = JSON.parse(fs.readFileSync(path.join(root, 'data', 'subscriptions.json'), 'utf8'));
  assert.equal(onDisk.users.Uowner.plan, 'family');
});

test('empty db imports existing JSON snapshot on init (migration)', async () => {
  const root = freshRoot();
  fs.writeFileSync(path.join(root, 'data', 'subscriptions.json'), JSON.stringify({
    users: {
      Uowner: { plan: 'family', tier: 'family', role: 'owner', expiresAt: Date.now() + 86400000, used: 5, month: new Date().toISOString().slice(0, 7) }
    },
    usedCodes: { 'FAMILY-OLD': 'Uowner' },
    dynamicCodes: {}
  }));
  const db = fakeDb();
  const store = createStore(root, { db });
  const result = await store.init();
  assert.equal(result.source, 'json-import');
  assert.equal(db.subscriptions.users.Uowner.used, 5);
  assert.equal(db.subscriptions.usedCodes['FAMILY-OLD'], 'Uowner');
  assert.equal(store.status('Uowner').used, 5);

  // mutation 後 write-through 到 db，JSON 備援同步更新。
  assert.equal(store.consume('Uowner').ok, true);
  await store.flush();
  assert.equal(db.subscriptions.users.Uowner.used, 6);
  const onDisk = JSON.parse(fs.readFileSync(path.join(root, 'data', 'subscriptions.json'), 'utf8'));
  assert.equal(onDisk.users.Uowner.used, 6);
});

test('db snapshot wins over JSON on init and refreshes JSON backup', async () => {
  const root = freshRoot();
  fs.writeFileSync(path.join(root, 'data', 'subscriptions.json'), JSON.stringify({
    users: { Ustale: { plan: 'free' } }, usedCodes: {}, dynamicCodes: {}
  }));
  const db = fakeDb({
    subscriptions: {
      users: {
        Uowner: { plan: 'family', tier: 'plus', role: 'owner', expiresAt: Date.now() + 86400000 }
      },
      usedCodes: {},
      dynamicCodes: { 'FAMILY-ABC': { owner: 'Uowner', createdAt: 1, expiresAt: Date.now() + 86400000 } }
    }
  });
  const store = createStore(root, { db });
  const result = await store.init();
  assert.equal(result.source, 'mysql');
  assert.equal(store.status('Uowner').quota, 500);
  assert.deepEqual(store.members('Uowner'), []);
  const onDisk = JSON.parse(fs.readFileSync(path.join(root, 'data', 'subscriptions.json'), 'utf8'));
  assert.ok(onDisk.users.Uowner);
  assert.equal(onDisk.users.Ustale, undefined);
});

test('db write failure does not break the store', async () => {
  const root = freshRoot();
  const db = fakeDb();
  db.saveSubscriptions = async () => { throw new Error('connection lost'); };
  const store = createStore(root, { db });
  await store.init();
  assert.equal(store.redeem('Uowner', 'FAMILY-TESTCODE').ok, true);
  await store.flush();
  assert.equal(store.status('Uowner').plan, 'family');
});

test('billing orders import JSON into empty db and write through', async () => {
  const root = freshRoot();
  fs.writeFileSync(path.join(root, 'data', 'orders.json'), JSON.stringify({
    orders: {
      MTOLD: { merOrderNo: 'MTOLD', userId: 'Uowner', tier: 'family', amount: 149, status: 'active', createdAt: 1, auths: [] }
    }
  }));
  const db = fakeDb();
  const store = createStore(root, { db });
  const billing = createBilling({
    rootDir: root,
    store,
    newebpay: { buildPeriodForm: () => ({}) },
    ezpay: { enabled: false },
    publicBaseUrl: 'https://example.test/maetong',
    db
  });
  const result = await billing.init();
  assert.equal(result.source, 'json-import');
  assert.equal(db.orders.orders.MTOLD.status, 'active');
  assert.equal(billing.activeOrderFor('Uowner').merOrderNo, 'MTOLD');
});

test('createDatabase with fake pool creates tables and writes snapshot in a transaction', async () => {
  const queries = [];
  const conn = {
    async query(sql, params) { queries.push([sql, params]); return [[]]; },
    async beginTransaction() { queries.push(['BEGIN']); },
    async commit() { queries.push(['COMMIT']); },
    async rollback() { queries.push(['ROLLBACK']); },
    release() {}
  };
  const pool = {
    async query(sql) {
      queries.push([sql]);
      if (sql.includes('FROM users')) {
        return [[{
          user_id: 'Uowner', plan: 'family', tier: 'family', role: 'owner',
          bound_by: null, expires_at: 9999999999999, month: '2026-12', used: 2,
          trial_used: 0, trial_started_at: null, trial_ends_at: null,
          auto_renew: 1, cancelled_at: null,
          custom_quota: 300, custom_caregivers: 3, extra: { futureField: 'keep-me' }
        }]];
      }
      if (sql.includes('FROM used_codes')) return [[{ code: 'FAMILY-X', user_id: 'Uowner' }]];
      if (sql.includes('FROM dynamic_codes')) return [[]];
      if (sql.includes('FROM institution_inquiries')) {
        return [[{
          id: 'inq1', company: '測試仲介', ubn: '12345678', contact: '王小明',
          phone: '0912345678', email: 'a@example.com', households: 50,
          message: '想了解', status: 'done', created_at: 10,
          handled_at: 20, handled_by: 'lin'
        }]];
      }
      if (sql.includes('FROM admin_codes')) {
        return [[{
          code: 'MAETONG-CUSTOM', tier: 'family', days: 30, note: '機構',
          quota: 300, caregivers: 3, created_at: 1, used_by: null, used_at: null
        }]];
      }
      return [[]];
    },
    async getConnection() { return conn; }
  };
  const db = createDatabase({ env: {}, pool });
  assert.equal(db.enabled, true);
  await db.init();
  const status = db.status();
  assert.equal(status.connected, true);
  assert.equal(status.tables.length, 10);
  assert.ok(status.tables.includes('users') && status.tables.includes('admin_codes'));
  assert.equal(status.lastError, null);
  assert.equal(queries.filter(([sql]) => sql.startsWith('CREATE TABLE IF NOT EXISTS')).length, 10);
  // 假 pool 查不到新欄位，模擬已部署舊表：應逐欄 ALTER 補上。
  const alters = queries.map(([sql]) => sql).filter(sql => sql.startsWith('ALTER TABLE'));
  assert.deepEqual(alters, [
    'ALTER TABLE users ADD COLUMN custom_quota INT NULL',
    'ALTER TABLE users ADD COLUMN custom_caregivers INT NULL',
    'ALTER TABLE admin_codes ADD COLUMN quota INT NULL',
    'ALTER TABLE admin_codes ADD COLUMN caregivers INT NULL'
  ]);

  const snapshot = await db.loadSubscriptions();
  assert.equal(snapshot.users.Uowner.autoRenew, true);
  assert.equal(snapshot.users.Uowner.used, 2);
  assert.equal(snapshot.users.Uowner.customQuota, 300);
  assert.equal(snapshot.users.Uowner.customCaregivers, 3);
  assert.equal(snapshot.users.Uowner.futureField, 'keep-me');
  assert.equal(snapshot.usedCodes['FAMILY-X'], 'Uowner');
  assert.equal(snapshot.adminCodes['MAETONG-CUSTOM'].quota, 300);
  assert.equal(snapshot.adminCodes['MAETONG-CUSTOM'].caregivers, 3);
  assert.equal(snapshot.institutionInquiries.inq1.company, '測試仲介');
  assert.equal(snapshot.institutionInquiries.inq1.households, 50);
  assert.equal(snapshot.institutionInquiries.inq1.status, 'done');
  assert.equal(snapshot.institutionInquiries.inq1.handledBy, 'lin');

  // 差異 upsert：載入後原樣存回不寫入；改一列只 upsert 那一列，
  // 不再 DELETE 全表重寫。
  const before = queries.length;
  await db.saveSubscriptions(snapshot);
  await db.flush();
  assert.equal(queries.length, before);
  snapshot.users.Uowner.used = 3;
  delete snapshot.usedCodes['FAMILY-X'];
  await db.saveSubscriptions(snapshot);
  await db.flush();
  assert.ok(db.status().lastWriteAt > 0);
  assert.equal(db.status().lastWriteError, null);
  const sqls = queries.slice(before).map(([sql]) => sql);
  assert.ok(sqls.includes('BEGIN') && sqls.includes('COMMIT'));
  assert.ok(sqls.some(sql => sql.startsWith('INSERT INTO users') && sql.includes('ON DUPLICATE KEY UPDATE')));
  assert.ok(!sqls.some(sql => sql === 'DELETE FROM users'));
  assert.ok(sqls.includes('DELETE FROM used_codes WHERE code = ?'));
  assert.ok(!sqls.some(sql => sql.startsWith('INSERT INTO admin_codes')));
  assert.ok(!sqls.some(sql => sql.startsWith('INSERT INTO institution_inquiries')));
});
