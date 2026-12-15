import test from 'node:test';
import assert from 'node:assert/strict';
import { findSupplierIntakeMatch } from '../src/utils/supplierIntakeMatching.js';

const product = overrides => ({
  id: 'PRODUCT-1',
  name: 'Samsung Washing Machine WPL 73641/42',
  category: 'Home Appliances',
  buyPrice: 4290,
  buyCostEntered: 4290,
  buyPriceIncludesGst: true,
  gstRate: 18,
  supplierPurchases: [],
  ...overrides
});

test('matches same product and purchase cost while preserving the existing product', () => {
  const existing = product();
  assert.equal(findSupplierIntakeMatch([existing], {
    name: 'Samsung Washing Machine WPL 73641/42', unitCost: 4290,
    unitCostIncludesGst: true, gstRate: 18
  }, 'SUP-1'), existing);
});

test('keeps the same product linked when its supplier cost changes', () => {
  const existing = product();
  assert.equal(findSupplierIntakeMatch([existing], {
    name: 'Samsung Washing Machine WPL 73641/42', unitCost: 4490,
    unitCostIncludesGst: true, gstRate: 18
  }, 'SUP-1'), existing);
});

test('does not merge products from different GST tax classes', () => {
  assert.equal(findSupplierIntakeMatch([product()], {
    name: 'Samsung Washing Machine WPL 73641/42', unitCost: 4290,
    unitCostIncludesGst: true, gstRate: 0
  }, 'SUP-1'), null);
});

test('matches a supplier bill alias for the same supplier even when its cost changes', () => {
  const existing = product({ name: 'Samsung Washing Machine WPL 73641/42', supplierPurchases: [
    { supplierId: 'SUP-1', supplierProductName: 'SWM WPL 73641/42', unitCost: 4290, unitCostEntered: 4290, unitCostIncludesGst: true, gstRate: 18 }
  ] });
  assert.equal(findSupplierIntakeMatch([existing], {
    name: 'SWM WPL 73641/42', unitCost: 4290, unitCostIncludesGst: true, gstRate: 18
  }, 'SUP-1'), existing);
  assert.equal(findSupplierIntakeMatch([existing], {
    name: 'SWM WPL 73641/42', unitCost: 4390, unitCostIncludesGst: true, gstRate: 18
  }, 'SUP-1'), existing);
  assert.equal(findSupplierIntakeMatch([existing], {
    name: 'SWM WPL 73641/42', unitCost: 4290, unitCostIncludesGst: true, gstRate: 18
  }, 'SUP-2'), null);
});

test('does not silently choose between duplicate same-cost products', () => {
  const products = [product({ id: 'PRODUCT-1' }), product({ id: 'PRODUCT-2' })];
  assert.equal(findSupplierIntakeMatch(products, {
    name: 'Samsung Washing Machine WPL 73641/42', unitCost: 4290,
    unitCostIncludesGst: true, gstRate: 18
  }, 'SUP-1'), null);
});
