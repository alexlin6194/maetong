import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createStore } from '../src/lib/subscription.mjs';

function freshStore() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maetong-sub-'));
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'invite-codes.json'),
    JSON.stringify({ codes: ['FAMILY-TESTCODE'] }));
  return createStore(root);
}

test('anonymous use does not bypass the quota', () => {
  const store = freshStore();
  assert.equal(store.consume('').ok, false);
  assert.equal(store.consume(null).ok, false);
  assert.equal(store.consume(undefined).ok, false);
});

test('free quota stops at 30', () => {
  const store = freshStore();
  for (let i = 0; i < 30; i++) assert.equal(store.consume('Ufree').ok, true);
  assert.equal(store.consume('Ufree').ok, false);
});

test('members only lists own caregivers and unbind is owner-only', () => {
  const store = freshStore();
  assert.equal(store.redeem('Uowner', 'FAMILY-TESTCODE').ok, true);
  const invite = store.createInvite('Uowner');
  assert.equal(invite.ok, true);
  assert.equal(store.redeem('Ucaregiver', invite.code).ok, true);

  assert.deepEqual(store.members('Uowner').map(m => m.memberId), ['Ucaregiver']);
  // A stranger sees nobody and cannot unbind the caregiver or the owner.
  assert.deepEqual(store.members('Ustranger'), []);
  assert.equal(store.unbind('Ustranger', 'Ucaregiver').ok, false);
  assert.equal(store.unbind('Ustranger', 'Uowner').ok, false);
  assert.equal(store.status('Ucaregiver').plan, 'family');
  assert.equal(store.status('Uowner').plan, 'family');

  assert.equal(store.unbind('Uowner', 'Ucaregiver').ok, true);
  assert.equal(store.status('Ucaregiver').plan, 'free');
  // The used invite cannot silently re-bind after unbinding.
  assert.equal(store.redeem('Ucaregiver', invite.code).ok, false);
});

test('invite codes are long, random and expire', () => {
  const store = freshStore();
  store.redeem('Uowner', 'FAMILY-TESTCODE');
  const a = store.createInvite('Uowner');
  const b = store.createInvite('Uowner');
  assert.match(a.code, /^FAMILY-[0-9A-F]{12}$/);
  assert.notEqual(a.code, b.code);
  assert.ok(a.expiresAt > Date.now());
  assert.ok(a.expiresAt <= Date.now() + 7 * 24 * 60 * 60 * 1000);
});
