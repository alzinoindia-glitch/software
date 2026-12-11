import test from 'node:test';
import assert from 'node:assert/strict';
import { validateBackupPayload } from '../src/utils/backupValidation.js';

test('accepts a complete backup and older backups that omit optional lists', () => {
  assert.equal(validateBackupPayload({ inventory: [], invoices: [], suppliers: [] }).valid, true);
  assert.equal(validateBackupPayload({ inventory: [], invoices: [] }).valid, true);
});

test('rejects malformed required and optional sections before restore', () => {
  assert.equal(validateBackupPayload({ inventory: {}, invoices: [] }).valid, false);
  assert.equal(validateBackupPayload({ inventory: [], invoices: [], suppliers: {} }).valid, false);
  assert.equal(validateBackupPayload({ inventory: [], invoices: [], shopConfig: [] }).valid, false);
});
