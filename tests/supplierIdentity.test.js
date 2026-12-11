import test from 'node:test';
import assert from 'node:assert/strict';
import {
  findDuplicateSupplier,
  normalizeSupplierPhone,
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
