import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findDuplicateSupplier,
  normalizeSupplierPhone,
  recoverSupplierProfilesFromInventory,
  validateSupplierDetails,
} from '../src/utils/supplierIdentity.js';

test('supplier can be recorded without an unavailable phone number', () => {
  assert.equal(validateSupplierDetails({ name: 'PM Telecom', phone: '' }), '');
});

test('supplier name is required and malformed optional phones are rejected', () => {
  assert.match(validateSupplierDetails({ name: '', phone: '' }), /business name/);
  assert.match(validateSupplierDetails({ name: 'PM Telecom', phone: '12345' }), /valid 10-digit phone/);
});

test('normalizes Indian phone number formats without accepting short numbers', () => {
  assert.equal(normalizeSupplierPhone('98765 43210'), '9876543210');
  assert.equal(normalizeSupplierPhone('+91 98765 43210'), '9876543210');
  assert.equal(normalizeSupplierPhone('09876543210'), '9876543210');
  assert.equal(normalizeSupplierPhone('12345'), null);
});

test('finds likely duplicates by GSTIN, phone, or normalized business name', () => {
  const suppliers = [
    { id: '1', name: 'Jai Mata Di', city: 'Hyderabad', phone: '', gstin: '' },
    { id: '2', name: 'PM Telecom', city: 'Hyderabad', phone: '9876543210', gstin: '29ABCDE1234F1Z5' },
  ];
  assert.equal(findDuplicateSupplier(suppliers, { name: 'Jai Mata Di', city: 'Hyderabad' })?.id, '1');
  assert.equal(findDuplicateSupplier(suppliers, { name: 'Other', phone: '+91 9876543210' })?.id, '2');
  assert.equal(findDuplicateSupplier(suppliers, { name: 'Other', gstin: '29-ABCDE1234F1Z5' })?.id, '2');
  assert.equal(findDuplicateSupplier(suppliers, { name: 'PM Telecom Ltd', city: 'Hyderabad' })?.id, '2');
});

test('supplier edit excludes itself from duplicate checks', () => {
  const suppliers = [{ id: '1', name: 'PM Telecom', city: 'Hyderabad', phone: '' }];
  assert.equal(findDuplicateSupplier(suppliers, { name: 'PM Telecom', city: 'Hyderabad' }, '1'), null);
});

test('recovers missing supplier directory shells from stock without inventing financial records', () => {
  const inventory = [
    { id: 'P1', supplierId: 'SUP-1', supplierName: 'PM Telecom', supplierPurchases: [{ supplierId: 'SUP-2', supplierName: 'Jai Mata Di' }] },
    { id: 'P2', supplierName: 'pm telecom' },
    { id: 'P3', units: [{ supplierId: 'SUP-3', supplierName: 'Jai Mata Di' }, { supplierName: 'New Vendor' }] }
  ];
  const recovered = recoverSupplierProfilesFromInventory([{ id: 'EXISTING', name: 'Samrat' }], inventory);
  assert.deepEqual(recovered.map(supplier => supplier.name), ['PM Telecom', 'Jai Mata Di', 'New Vendor']);
  assert.equal(recovered[0].id, 'SUP-1');
  assert.equal(recovered[0].recoveredFromInventory, true);
  assert.deepEqual(recovered[0].purchaseBills, []);
  assert.deepEqual(recovered[0].payments, []);
  assert.equal(recovered[0].balancePayable, 0);
});
