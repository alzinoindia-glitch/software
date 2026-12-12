import test from 'node:test';
import assert from 'node:assert/strict';
import { getPurchaseCostBreakdown, getSalePriceBreakdown, splitSaleLinesByTaxClass } from '../src/utils/gstPricing.js';

test('splits mixed sale lines into GST and Non-GST bills without losing zero-rate GST products', () => {
  const gst = { id: 'A', isGst: true, gstRate: 18 };
  const zeroRateGst = { id: 'B', isGst: true, gstRate: 0 };
  const nonGst = { id: 'C', isGst: false, gstRate: 0 };
  const groups = splitSaleLinesByTaxClass([gst, nonGst, zeroRateGst]);
  assert.deepEqual(groups.gst.map(line => line.id), ['A', 'B']);
  assert.deepEqual(groups.nonGst.map(line => line.id), ['C']);
});

test('keeps GST-inclusive supplier cost unchanged in inventory landed cost', () => {
  const purchase = getPurchaseCostBreakdown(1180, 18, true);
  assert.deepEqual(purchase, { entered: 1180, taxable: 1000, gst: 180, gross: 1180 });
});

test('purchase at ₹125 inclusive of 25% GST stocks at ₹125 and bills as ₹100 plus ₹25 GST', () => {
  const purchase = getPurchaseCostBreakdown(125, 25, true);
  const sale = getSalePriceBreakdown(purchase.gross, 1, 25, true, true);
  assert.deepEqual(purchase, { entered: 125, taxable: 100, gst: 25, gross: 125 });
  assert.deepEqual(sale, { taxable: 100, gst: 25, gross: 125 });
});

test('adds GST once only when the supplier quoted a pre-GST cost', () => {
  const purchase = getPurchaseCostBreakdown(1000, 18, false);
  assert.deepEqual(purchase, { entered: 1000, taxable: 1000, gst: 180, gross: 1180 });
});

test('does not add GST again to a GST-inclusive selling price', () => {
  const sale = getSalePriceBreakdown(1180, 1, 18, true, true);
  assert.deepEqual(sale, { taxable: 1000, gst: 180, gross: 1180 });
});

test('keeps zero-rate products at zero GST on a GST invoice', () => {
  const sale = getSalePriceBreakdown(1000, 1, 0, true, true);
  assert.deepEqual(sale, { taxable: 1000, gst: 0, gross: 1000 });
});
