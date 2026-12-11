import test from 'node:test';
import assert from 'node:assert/strict';
import { orgScopedRecoveryKey, restoreMissingOrgRecoveryData } from '../src/utils/orgScopedRecovery.js';

const makeStorage = initial => {
  const values = new Map(Object.entries(initial || {}));
  return {
    getItem: key => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, value),
    values
  };
};

test('recovery snapshots use an organization-specific IndexedDB key', () => {
  assert.equal(orgScopedRecoveryKey('shop-1'), 'ALZINO_ERP_ORG_RECOVERY_shop-1');
});

test('restores missing local data only for the matching shop and keeps valid empty state', () => {
  const storage = makeStorage({ ALZINO_ERP_INVOICES: '[]' });
  const restored = restoreMissingOrgRecoveryData({
    organizationId: 'shop-1',
    snapshot: { organizationId: 'shop-1', domains: { INVENTORY: [{ id: 'P1' }], INVOICES: [{ id: 'I1' }] } },
    storage,
    keys: ['INVENTORY', 'INVOICES']
  });
  assert.deepEqual(restored, ['INVENTORY']);
  assert.deepEqual(JSON.parse(storage.getItem('ALZINO_ERP_INVENTORY')), [{ id: 'P1' }]);
  assert.deepEqual(JSON.parse(storage.getItem('ALZINO_ERP_INVOICES')), []);
});

test('does not restore another shop’s cache or overwrite valid local snapshots', () => {
  const storage = makeStorage({ ALZINO_ERP_INVENTORY: '[{"id":"local"}]' });
  const restored = restoreMissingOrgRecoveryData({
    organizationId: 'shop-2',
    snapshot: { organizationId: 'shop-1', domains: { INVENTORY: [{ id: 'other-shop' }] } },
    storage,
    keys: ['INVENTORY']
  });
  assert.deepEqual(restored, []);
  assert.deepEqual(JSON.parse(storage.getItem('ALZINO_ERP_INVENTORY')), [{ id: 'local' }]);
});

test('repairs corrupt local JSON from same-shop recovery data', () => {
  const storage = makeStorage({ ALZINO_ERP_SUPPLIERS: '{bad' });
  const restored = restoreMissingOrgRecoveryData({
    organizationId: 'shop-1',
    snapshot: { organizationId: 'shop-1', domains: { SUPPLIERS: [{ id: 'S1' }] } },
    storage,
    keys: ['SUPPLIERS']
  });
  assert.deepEqual(restored, ['SUPPLIERS']);
  assert.deepEqual(JSON.parse(storage.getItem('ALZINO_ERP_SUPPLIERS')), [{ id: 'S1' }]);
});

test('restores custom product options and technicians from their dedicated storage keys', () => {
  const storage = makeStorage();
  const restored = restoreMissingOrgRecoveryData({
    organizationId: 'shop-1',
    snapshot: { organizationId: 'shop-1', domains: {
      CUSTOM_TAXONOMY: { categories: ['Cables'], brandsByCategory: { Cables: ['Nayra'] }, subcategoriesByCategory: {} },
      CUSTOM_TECHNICIANS: ['Tech A']
    } },
    storage,
    keys: ['CUSTOM_TAXONOMY', 'CUSTOM_TECHNICIANS']
  });
  assert.deepEqual(restored, ['CUSTOM_TAXONOMY', 'CUSTOM_TECHNICIANS']);
  assert.deepEqual(JSON.parse(storage.getItem('ALZINO_CUSTOM_CATEGORIES')), ['Cables']);
  assert.deepEqual(JSON.parse(storage.getItem('ALZINO_CUSTOM_BRANDS_BY_CAT')), { Cables: ['Nayra'] });
  assert.deepEqual(JSON.parse(storage.getItem('ALZINO_CUSTOM_TECHNICIANS')), ['Tech A']);
});
