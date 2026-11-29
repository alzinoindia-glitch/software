import test from 'node:test';
import assert from 'node:assert/strict';
import { getSupplierLineIdentifiers, normalizeSupplierLineIdentifiers, parseSupplierIdentifierList, validateSupplierLineIdentifiers } from '../src/utils/supplierIdentifiers.js';

test('quantity-only supplier receipt is valid when invoice has no IMEI or serial column', () => {
  const line = { imei1Values: [], imei2Values: [], identifiers: [] };
  assert.equal(validateSupplierLineIdentifiers({ line, quantity: 5, imeiTracked: false }), '');
  assert.deepEqual(getSupplierLineIdentifiers(line, false), []);
});

test('allows partial identifiers while keeping them attached to their received units', () => {
  const line = { imei1Values: ['111', '222', '333'], imei2Values: [], identifiers: [] };
  assert.equal(validateSupplierLineIdentifiers({ line, quantity: 5, imeiTracked: true }), '');
  assert.deepEqual(getSupplierLineIdentifiers(line, true), ['111', '222', '333']);
});

test('rejects excess, repeated, and already-stocked identifiers', () => {
  assert.match(validateSupplierLineIdentifiers({ line: { identifiers: ['a', 'b'] }, quantity: 1, imeiTracked: false }), /More identifiers/);
  assert.match(validateSupplierLineIdentifiers({ line: { imei1Values: ['a'], imei2Values: ['A'] }, quantity: 1, imeiTracked: true }), /repeated/);
  assert.match(validateSupplierLineIdentifiers({ line: { identifiers: ['serial-1'] }, quantity: 1, imeiTracked: false, existingIdentifiers: ['SERIAL-1'] }), /already exists/);
});

test('parses one identifier per line, comma, or semicolon', () => {
  assert.deepEqual(parseSupplierIdentifierList('IMEI-1\nIMEI-2, IMEI-3; IMEI-4'), ['IMEI-1', 'IMEI-2', 'IMEI-3', 'IMEI-4']);
});

test('moves invoice identifiers into the correct fields after product category is confirmed', () => {
  const fromPdf = { identifiers: ['IMEI-1', 'IMEI-2'], imei1Values: [] };
  assert.deepEqual(normalizeSupplierLineIdentifiers(fromPdf, true), { identifiers: [], imei1Values: ['IMEI-1', 'IMEI-2'] });
  const fromNewPhone = { identifiers: [], imei1Values: ['SN-1'] };
  assert.deepEqual(normalizeSupplierLineIdentifiers(fromNewPhone, false), { identifiers: ['SN-1'], imei1Values: [] });
});

