import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSupplierInvoiceNumber } from '../src/utils/supplierInvoiceNumber.js';

test('invoice numbers with prefixes, leading zeroes, or punctuation match one supplier bill', () => {
  const canonical = normalizeSupplierInvoiceNumber('E-INV/0855/26-27');
  assert.equal(canonical, '855/26/27');
  assert.equal(normalizeSupplierInvoiceNumber('855/26-27'), canonical);
  assert.equal(normalizeSupplierInvoiceNumber('855 26 27'), canonical);
  assert.equal(normalizeSupplierInvoiceNumber('INV # 855 / 26 / 27'), canonical);
});

test('different invoice numbers remain distinct', () => {
  assert.notEqual(normalizeSupplierInvoiceNumber('855/26-27'), normalizeSupplierInvoiceNumber('856/26-27'));
});
