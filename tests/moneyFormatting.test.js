import test from 'node:test';
import assert from 'node:assert/strict';
import { formatSignedRupees } from '../src/utils/moneyFormatting.js';

test('formats positive rupee amounts with one plus sign', () => {
  assert.equal(formatSignedRupees(1234.5), '+₹1,234.5');
});

test('formats negative rupee amounts with one minus sign and absolute digits', () => {
  assert.equal(formatSignedRupees(-1234.5), '-₹1,234.5');
});

test('formats invalid amounts safely without combining signs', () => {
  assert.equal(formatSignedRupees(Number.NaN), '+₹0');
});
