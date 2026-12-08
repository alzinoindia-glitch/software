import test from 'node:test';
import assert from 'node:assert/strict';
import { getInvoiceTaxableAmount, isNonGstInvoice, splitGstr1Invoices } from '../src/utils/gstr1Accounting.js';

test('keeps Non-GST bills out of taxable B2B and B2C GSTR-1 buckets', () => {
  const invoices = [
    { invoiceNo: 'ALZ-EST-0106', grandTotal: 22250, taxableAmount: 18855.93 },
    { invoiceNo: 'GST-1001', customerGstin: '36ABCDE1234F1Z5', grandTotal: 118, taxableAmount: 100 },
    { invoiceNo: 'GST-1002', grandTotal: 236, taxableAmount: 200 }
  ];
  const split = splitGstr1Invoices(invoices);

  assert.deepEqual(split.nonGstInvoices.map(invoice => invoice.invoiceNo), ['ALZ-EST-0106']);
  assert.deepEqual(split.b2bInvoices.map(invoice => invoice.invoiceNo), ['GST-1001']);
  assert.deepEqual(split.b2cInvoices.map(invoice => invoice.invoiceNo), ['GST-1002']);
});

test('preserves an explicit zero taxable amount and recognizes legacy Non-GST estimates', () => {
  const invoice = { invoiceNo: 'ALZ-EST-0205', taxableAmount: 0, grandTotal: 700 };
  assert.equal(isNonGstInvoice(invoice), true);
  assert.equal(getInvoiceTaxableAmount(invoice), 0);
});
