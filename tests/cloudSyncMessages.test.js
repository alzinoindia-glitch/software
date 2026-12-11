import test from 'node:test';
import assert from 'node:assert/strict';
import { getCloudSyncMessage } from '../src/utils/cloudSyncMessages.js';

test('offline sync copy tells the owner the local change is retained', () => {
  assert.match(getCloudSyncMessage(new Error('fetch failed'), { online: false }), /saved on this device/i);
});

test('session errors request sign-in without exposing server details', () => {
  const message = getCloudSyncMessage(new Error('invalid JWT: secret server diagnostic'), { online: true });
  assert.match(message, /sign-in needs refreshing/i);
  assert.doesNotMatch(message, /JWT|secret server diagnostic/i);
});

test('permission errors use plain-language instructions', () => {
  const message = getCloudSyncMessage(new Error('row-level security policy violation'), { online: true });
  assert.match(message, /store administrator/i);
  assert.doesNotMatch(message, /row-level security/i);
});

test('load failures advise retry before editing without disclosing backend internals', () => {
  const message = getCloudSyncMessage(new Error('store_state schema cache failure'), { operation: 'load' });
  assert.match(message, /retry before editing/i);
  assert.doesNotMatch(message, /schema cache/i);
});
