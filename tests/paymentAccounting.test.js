import test from 'node:test';
import assert from 'node:assert/strict';
import { getCollectedPaymentTotals, getInvoicePaymentEntries } from '../src/utils/paymentAccounting.js';
import { getLocalDateString, normalizeBusinessDate } from '../src/utils/dateUtils.js';

test('split tender receipts are reported under the correct payment methods', () => {
  const totals = getCollectedPaymentTotals([{
    date: '2026-12-12',
    grandTotal: 1000,
    paidAmount: 1000,
    paymentMode: 'Split (Cash + UPI)',
    splitDetails: { cashAmount: 300, upiAmount: 700 }
  }], date => date === '2026-12-12');
  assert.deepEqual(totals, { total: 1000, cash: 300, upi: 700, card: 0, other: 0 });
});

test('later payments are counted by payment date and tender, without recounting the original receipt', () => {
  const invoice = {
    date: '2026-12-10',
    grandTotal: 1000,
    paidAmount: 1000,
    paymentMode: 'Cash',
    payments: [{ date: '2026-12-12T08:00:00.000Z', amount: 400, mode: 'UPI' }]
  };
  const today = getCollectedPaymentTotals([invoice], date => date === '2026-12-12');
  const all = getCollectedPaymentTotals([invoice]);
  assert.deepEqual(today, { total: 400, cash: 0, upi: 400, card: 0, other: 0 });
  assert.deepEqual(all, { total: 1000, cash: 600, upi: 400, card: 0, other: 0 });
});

test('EMI down payments count as received while the financed amount is excluded', () => {
  const entries = getInvoicePaymentEntries({
    date: '2026-12-12',
    grandTotal: 10000,
    paidAmount: 2000,
    paymentMode: 'EMI (Finance Partner)',
    emiDetails: { downPayment: 2000, downPaymentMode: 'UPI' }
  });
  assert.deepEqual(entries, [{ amount: 2000, method: 'UPI', date: '2026-12-12' }]);
});

test('legacy paid invoices without a paid amount retain their saved payment mode', () => {
  assert.deepEqual(getCollectedPaymentTotals([{
    date: '2026-12-12', grandTotal: 250, paymentMode: 'Cash'
  }], date => date === '2026-12-12'), { total: 250, cash: 250, upi: 0, card: 0, other: 0 });
});

test('timestamp records use the local business date while date-only records remain unchanged', () => {
  const timestamp = '2026-12-11T20:00:00.000Z';
  assert.equal(normalizeBusinessDate(timestamp), getLocalDateString(new Date(timestamp)));
  assert.equal(normalizeBusinessDate('2026-12-12'), '2026-12-12');
});
