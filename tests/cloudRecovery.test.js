import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudOverwriteRecoveryDraft, persistCloudRecoveryDraft, prepareCloudOverwrite } from '../src/utils/cloudRecovery.js';

test('archives non-empty local data before replacing it with a different cloud snapshot', () => {
  const draft = createCloudOverwriteRecoveryDraft({
    key: 'SUPPLIERS',
    localPayload: [{ id: 'local', name: 'Local supplier' }],
    cloudPayload: [{ id: 'cloud', name: 'Cloud supplier' }],
    savedAt: '2026-12-11T10:00:00.000Z'
  });
  assert.equal(draft.key, 'SUPPLIERS');
  assert.equal(draft.reason, 'cloud-snapshot-replaced-local-copy');
  assert.deepEqual(draft.payload, [{ id: 'local', name: 'Local supplier' }]);
});

test('does not create recovery copies for empty or identical payloads', () => {
  assert.equal(createCloudOverwriteRecoveryDraft({ key: 'INVENTORY', localPayload: [], cloudPayload: [{ id: 'P1' }] }), null);
  assert.equal(createCloudOverwriteRecoveryDraft({ key: 'INVOICES', localPayload: [{ id: 'I1' }], cloudPayload: [{ id: 'I1' }] }), null);
});

test('persists recovery copies under a unique local key without changing the snapshot', () => {
  const values = new Map();
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value)
  };
  const saved = persistCloudRecoveryDraft({ key: 'INVENTORY', payload: [{ id: 'P1' }] }, { storage, now: () => 42 });
  assert.equal(saved.storageKey, 'ALZINO_ERP_SYNC_RECOVERY_INVENTORY_42');
  assert.deepEqual(JSON.parse(values.get(saved.storageKey)).payload, [{ id: 'P1' }]);
  const second = persistCloudRecoveryDraft({ key: 'INVENTORY', payload: [{ id: 'P2' }] }, { storage, now: () => 42 });
  assert.equal(second.storageKey, 'ALZINO_ERP_SYNC_RECOVERY_INVENTORY_42_1');
  assert.deepEqual(JSON.parse(values.get(saved.storageKey)).payload, [{ id: 'P1' }]);
});

test('does not throw when browser storage is unavailable', () => {
  assert.equal(persistCloudRecoveryDraft({ key: 'INVENTORY', payload: [] }, { storage: null }), null);
});

test('blocks cloud replacement when a differing local snapshot cannot be recovered', () => {
  const result = prepareCloudOverwrite({
    key: 'INVENTORY',
    localPayload: [{ id: 'local' }],
    cloudPayload: [{ id: 'cloud' }]
  }, { storage: null });
  assert.equal(result.canOverwrite, false);
  assert.equal(result.recoveryDraft, null);
});

test('allows cloud replacement without a backup when local data is empty or equal', () => {
  assert.equal(prepareCloudOverwrite({ key: 'INVENTORY', localPayload: [], cloudPayload: [{ id: 'P1' }] }, { storage: null }).canOverwrite, true);
  assert.equal(prepareCloudOverwrite({ key: 'INVENTORY', localPayload: [{ id: 'P1' }], cloudPayload: [{ id: 'P1' }] }, { storage: null }).canOverwrite, true);
});
