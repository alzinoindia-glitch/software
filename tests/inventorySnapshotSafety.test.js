import test from 'node:test';
import assert from 'node:assert/strict';
import {
  countValidInventoryProducts,
  inventoryLastGoodKey,
  readLastGoodInventorySnapshot,
  saveLastGoodInventorySnapshot,
  shouldPreserveInventorySnapshot
} from '../src/utils/inventorySnapshotSafety.js';

const products = count => Array.from({ length: count }, (_, index) => ({ id: `p-${index}`, name: `Product ${index}` }));

test('rejects empty and sharply truncated inventory snapshots when saved stock exists', () => {
  const saved = products(100);
  assert.equal(shouldPreserveInventorySnapshot(saved, []), true);
  assert.equal(shouldPreserveInventorySnapshot(saved, products(49)), true);
  assert.equal(shouldPreserveInventorySnapshot(saved, products(50)), false);
});

test('allows initial inventory and ordinary count changes', () => {
  assert.equal(shouldPreserveInventorySnapshot([], products(1)), false);
  assert.equal(shouldPreserveInventorySnapshot(products(100), products(75)), false);
  assert.equal(shouldPreserveInventorySnapshot(products(100), null), true);
});

test('last-good snapshots are scoped by organization and refuse destructive replacement', () => {
  const entries = new Map();
  const storage = {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value)
  };
  const saved = products(100);
  assert.equal(inventoryLastGoodKey('shop-a'), 'ALZINO_ERP_INVENTORY_LAST_GOOD_shop-a');
  assert.equal(saveLastGoodInventorySnapshot(saved, storage, 'shop-a'), true);
  assert.equal(saveLastGoodInventorySnapshot(products(5), storage, 'shop-a'), false);
  assert.equal(countValidInventoryProducts(readLastGoodInventorySnapshot(storage, 'shop-a')), 100);
  assert.equal(readLastGoodInventorySnapshot(storage, 'shop-b'), null);
});
