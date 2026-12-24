import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore, taipeiMonth } from '../src/lib/subscription.mjs';
import { fetchWithTimeout, upstreamError } from '../src/lib/http.mjs';
import { cleanupGeneratedAudio } from '../src/lib/tts.mjs';
import { createBilling } from '../src/lib/billing.mjs';
import { APP_VERSION } from '../src/lib/version.mjs';

function freshStore() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maetong-hard-'));
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'invite-codes.json'),
    JSON.stringify({ codes: ['FAMILY-TESTCODE'] }));
  return { root, store: createStore(root) };
}

test('family quota is a shared pool for owner and caregiver', () => {
  const { store } = freshStore();
  store.redeem('Uowner', 'FAMILY-TESTCODE');
  const invite = store.createInvite('Uowner');
  store.redeem('Ucaregiver', invite.code);
  assert.equal(store.consume('Uowner').used, 1);
  assert.equal(store.consume('Ucaregiver').used, 2);
  assert.equal(store.status('Uowner').used, 2);
  assert.equal(store.status('Ucaregiver').used, 2);
  assert.equal(store.status('Ucaregiver').remaining, 198);
});

test('refund returns the sentence once and only once', () => {
  const { store } = freshStore();
  store.redeem('Uowner', 'FAMILY-TESTCODE');
  const usage = store.consume('Uowner');
  assert.equal(usage.used, 1);
  assert.equal(store.refund(usage.consumption).ok, true);
  assert.equal(store.status('Uowner').used, 0);
  assert.equal(store.refund(usage.consumption).ok, false);
  assert.equal(store.status('Uowner').used, 0);
  // 試用退回
  const trial = store.consume('Utrial');
  assert.equal(store.status('Utrial').used, 1);
  store.refund(trial.consumption);
  assert.equal(store.status('Utrial').used, 0);
});

test('quota month follows Asia/Taipei', () => {
  // UTC 2026-12-31 16:30 = 台灣 2027-01-01 00:30
  assert.equal(taipeiMonth(new Date('2026-12-31T16:30:00Z')), '2027-01');
  assert.equal(taipeiMonth(new Date('2026-12-31T15:30:00Z')), '2026-12');
});

test('fetchWithTimeout aborts slow upstream with safe message', async () => {
  const slow = (url, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => {
      const e = new Error('aborted');
      e.name = 'TimeoutError';
      reject(e);
    });
  });
  await assert.rejects(
    fetchWithTimeout('https://example.test', {}, { timeoutMs: 10, label: '測試', fetchFn: slow }),
    error => error.code === 'UPSTREAM_TIMEOUT' && error.expose && !error.message.includes('example')
  );
});

test('upstreamError does not leak response body', async () => {
  const response = new Response('secret-provider-detail', { status: 500 });
  const error = await upstreamError(response, '語音辨識');
  assert.ok(!error.message.includes('secret-provider-detail'));
  assert.equal(error.statusCode, 502);
});

test('cleanupGeneratedAudio removes old unreferenced mp3 only', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maetong-audio-'));
  const dir = path.join(root, 'data', 'generated');
  fs.mkdirSync(dir, { recursive: true });
  const old = Date.now() - 30 * 24 * 60 * 60 * 1000;
  for (const name of ['old.mp3', 'kept.mp3', 'fresh.mp3', 'note.txt']) {
    fs.writeFileSync(path.join(dir, name), 'x');
    if (name !== 'fresh.mp3') fs.utimesSync(path.join(dir, name), new Date(old), new Date(old));
  }
  const removed = cleanupGeneratedAudio(root, { keep: new Set(['kept.mp3']) });
  assert.equal(removed, 1);
  assert.ok(!fs.existsSync(path.join(dir, 'old.mp3')));
  assert.ok(fs.existsSync(path.join(dir, 'kept.mp3')));
  assert.ok(fs.existsSync(path.join(dir, 'fresh.mp3')));
  assert.ok(fs.existsSync(path.join(dir, 'note.txt')));
});

test('invoice retry scheduler runs and stops; disabled ezpay is a no-op', async () => {
  const { root, store } = freshStore();
  let attempts = 0;
  const billing = createBilling({
    rootDir: root, store,
    newebpay: { enabled: true },
    ezpay: { enabled: true, issueInvoice: async () => { attempts++; return { InvoiceNumber: 'AA1' }; } },
    publicBaseUrl: 'https://example.test'
  });
  // 無 pending 時排程 tick 不呼叫 ezPay
  const stop = billing.startInvoiceRetryScheduler({ intervalMs: 20, initialDelayMs: 5 });
  await new Promise(r => setTimeout(r, 60));
  stop();
  assert.equal(attempts, 0);
  assert.equal(typeof billing.startInvoiceRetryScheduler({ intervalMs: 0 }), 'function');

  const disabled = createBilling({
    rootDir: root, store, newebpay: { enabled: false },
    ezpay: { enabled: false }, publicBaseUrl: 'https://example.test'
  });
  assert.equal(await disabled.retryPendingInvoices(), 0);
});

test('admin page has sync-cancel button; polling is throttled', () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const admin = fs.readFileSync(path.join(root, 'public', 'admin.html'), 'utf8');
  assert.ok(admin.includes('data-order-cancel'));
  assert.ok(admin.includes('/api/admin/orders/mark-cancelled'));
  const app = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');
  assert.ok(!app.includes('refreshMembers,3000'));
  assert.ok(!app.includes('},5000)'));
  assert.ok(app.includes('document.hidden'));
});

test('env example documents MAETONG_ prefix and package version matches', () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const envExample = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  for (const key of ['MAETONG_NEWEBPAY_ENV', 'MAETONG_NEWEBPAY_MERCHANT_ID',
    'MAETONG_NEWEBPAY_HASH_KEY', 'MAETONG_NEWEBPAY_HASH_IV']) {
    assert.ok(envExample.includes(key), key);
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.version, APP_VERSION);
});
