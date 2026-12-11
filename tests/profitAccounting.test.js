import test from 'node:test';
import assert from 'node:assert/strict';
import { getGrossSaleProfit, getInvoiceProfitSummary } from '../src/utils/profitAccounting.js';
import { getSecondHandMarginBreakdown } from '../src/utils/gstPricing.js';
import { getReturnProfitBasis, sumReturnProfitAdjustments } from '../src/utils/returnAccounting.js';

test('POS gross margin uses final discounted amount minus recorded purchase cost', () => {
  assert.equal(getGrossSaleProfit(4600, 4290), 310);
  assert.equal(getGrossSaleProfit(7490 - 2890, 4290), 310);
  assert.equal(getGrossSaleProfit(4000, 4290), -290);
});

test('calculates margin from final billed sale and cost after confirmed ITC', () => {
  const summary = getInvoiceProfitSummary({
    grandTotal: 150,
    totalProfit: 42.86,
    items: [{
      qty: 1,
      total: 150,
      taxable: 142.86,
      gstAmount: 7.14,
      buyPrice: 105,
      buyCostBase: 100,
      purchaseGstRate: 5,
      inputTaxCreditClaimed: true,
      profitCostOfGoods: 100,
      profitCostPerUnit: 100
    }]
  });

  assert.equal(summary.revenue, 142.86);
  assert.equal(summary.cost, 100);
  assert.equal(summary.profit, 50);
  assert.equal(Number(summary.marginPct.toFixed(2)), 33.33);
});

test('does not apply the invoice discount twice when tax values already include it', () => {
  const summary = getInvoiceProfitSummary({
    grandTotal: 105,
    discount: 10,
    discountIncludedInTaxBreakdown: true,
    items: [{
      qty: 1,
      total: 105,
      taxable: 100,
      gstAmount: 5,
      buyPrice: 80,
      profitCostOfGoods: 80
    }]
  });

  assert.equal(summary.revenue, 100);
  assert.equal(summary.profit, 25);
});

test('derives recoverable input GST from a supplier unit cost marked GST-inclusive', () => {
  const summary = getInvoiceProfitSummary({
    items: [{
      qty: 1,
      total: 150,
      taxable: 142.86,
      gstAmount: 7.14,
      buyPrice: 105,
      purchaseGstRate: 5,
      buyPriceIncludesGst: true,
      inputTaxCreditClaimed: true
    }]
  });

  assert.equal(summary.cost, 100);
  assert.equal(summary.profit, 50);
  assert.equal(summary.costCoverageComplete, true);
});

test('recalculates cost by current invoice quantity from the per-unit purchase basis', () => {
  const summary = getInvoiceProfitSummary({
    items: [{ qty: 2, total: 300, taxable: 300, gstAmount: 0, profitCostPerUnit: 100 }]
  });

  assert.equal(summary.cost, 200);
  assert.equal(summary.profit, 100);
});

test('recalculates cost from sold supplier units when the saved quantity changes', () => {
  const summary = getInvoiceProfitSummary({
    items: [{
      qty: 2,
      total: 300,
      taxable: 300,
      profitCostOfGoods: 90,
      soldUnitRecords: [{ purchaseCost: 90 }, { purchaseCost: 100 }]
    }]
  });

  assert.equal(summary.cost, 190);
  assert.equal(summary.profit, 110);
});

test('uses the saved invoice profit when historical purchase cost is unavailable', () => {
  const summary = getInvoiceProfitSummary({
    totalProfit: 25,
    items: [{ qty: 1, total: 118, taxable: 100, gstAmount: 18 }]
  });

  assert.equal(summary.profit, 25);
  assert.equal(summary.cost, null);
  assert.equal(summary.marginPct, null);
  assert.equal(summary.costCoverageComplete, false);
});

test('keeps unknown profit unknown when neither a cost nor a saved profit exists', () => {
  const summary = getInvoiceProfitSummary({
    items: [{ qty: 1, total: 118, taxable: 100, gstAmount: 18 }]
  });

  assert.equal(summary.profit, null);
  assert.equal(summary.marginPct, null);
});

test('uses ALZ-INV-0257 sale-time cost and keeps its saved legacy GST totals', () => {
  const summary = getInvoiceProfitSummary({
    invoiceNo: 'ALZ-INV-0257',
    grandTotal: 449.82,
    discount: 375,
    cgstTotal: 62.91,
    sgstTotal: 62.91,
    items: [{ qty: 1, total: 824.82, taxable: 699, gstRate: 18, buyPrice: 90 }]
  });

  assert.equal(summary.cost, 90);
  assert.equal(summary.costCoverageComplete, true);
  assert.equal(summary.revenue, 324);
  assert.equal(summary.profit, 359.82);
  assert.equal(summary.lines[0].gst, 125.82);
});

test('recovers missing invoice line cost from complete sale-time supplier allocations', () => {
  const summary = getInvoiceProfitSummary({
    isNonGst: true,
    grandTotal: 500,
    items: [{
      qty: 2,
      total: 500,
      buyPrice: 0,
      supplierAllocations: [
        { quantity: 1, purchaseCostTotal: 120 },
        { quantity: 1, purchaseCostTotal: 150 }
      ]
    }]
  });

  assert.equal(summary.cost, 270);
  assert.equal(summary.profit, 230);
  assert.equal(summary.costCoverageComplete, true);
});

test('does not treat partial supplier allocations as complete sale cost', () => {
  const summary = getInvoiceProfitSummary({
    items: [{ qty: 2, total: 500, supplierAllocations: [{ quantity: 1, purchaseCostTotal: 120 }] }]
  });

  assert.equal(summary.cost, null);
  assert.equal(summary.costCoverageComplete, false);
});

test('recalculates a GST invoice from taxable sales and recoverable purchase GST without mutation', () => {
  const invoice = {
    totalProfit: 5432.21,
    items: [{
      qty: 1,
      total: 22250,
      taxable: 18855.93,
      gstAmount: 3394.07,
      costOfGoods: 19845,
      purchaseGstRate: 18,
      buyPriceIncludesGst: true,
      inputTaxCreditClaimed: true
    }]
  };
  const savedInvoice = structuredClone(invoice);
  const summary = getInvoiceProfitSummary(invoice);

  assert.equal(summary.revenue, 18855.93);
  assert.equal(summary.cost, 16817.8);
  assert.equal(summary.profit, 5432.2);
  assert.deepEqual(invoice, savedInvoice, 'historical invoice object is not modified');
});

test('does not strip stale GST fields from a non-GST estimate', () => {
  const summary = getInvoiceProfitSummary({
    isNonGst: true,
    items: [{ qty: 1, total: 22250, taxable: 18855.93, gstAmount: 3394.07, costOfGoods: 19845 }]
  });

  assert.equal(summary.profit, 2405);
  assert.equal(summary.revenue, 22250);
  assert.equal(summary.lines[0].gst, 0);
});

test('uses the full recorded supplier cost when purchase ITC was not claimed', () => {
  const summary = getInvoiceProfitSummary({
    items: [{ qty: 1, total: 22250, taxable: 18855.93, gstAmount: 3394.07, costOfGoods: 19845, purchaseGstRate: 18 }]
  });

  assert.equal(summary.cost, 19845);
  assert.equal(summary.profit, 2405);
});

test('discounted GST-inclusive POS sale compares final customer payment to recorded gross cost', () => {
  const summary = getInvoiceProfitSummary({
    grandTotal: 4600,
    discount: 2890,
    items: [{
      qty: 1,
      total: 7490,
      taxable: 6347.46,
      gstAmount: 1142.54,
      buyPrice: 4290,
      costOfGoods: 4290,
      purchaseGstRate: 18,
      buyPriceIncludesGst: true,
      inputTaxCreditClaimed: false
    }]
  });

  assert.equal(summary.grossRevenue, 4600);
  assert.equal(summary.cost, 4290);
  assert.equal(summary.profit, 310);
});

test('applies GST only to positive margin for an explicitly eligible second-hand sale', () => {
  const margin = getSecondHandMarginBreakdown(22250, 19845, 18);
  const summary = getInvoiceProfitSummary({
    isUsedMobileMarginScheme: true,
    totalProfit: 5432.21,
    items: [{
      qty: 1,
      total: margin.gross,
      taxable: margin.taxable,
      gstAmount: margin.gst,
      costOfGoods: 19845,
      profitCostOfGoods: 19845
    }]
  });

  assert.equal(margin.marginGross, 2405);
  assert.equal(margin.taxable + margin.gst, 2405);
  assert.equal(summary.profit, margin.profitAfterOutputGst);
  assert.equal(summary.revenue, 22250 - margin.gst);
  assert.equal(getSecondHandMarginBreakdown(19000, 19845, 18).gst, 0);
});

test('applies refurbished sale discount before eligible margin GST and profit', () => {
  const saleAfterDiscount = 22000;
  const margin = getSecondHandMarginBreakdown(saleAfterDiscount, 19845, 18);
  const summary = getInvoiceProfitSummary({
    isUsedMobileMarginScheme: true,
    discount: 250,
    discountIncludedInTaxBreakdown: true,
    items: [{ qty: 1, rate: 22250, total: saleAfterDiscount, taxable: margin.taxable, gstAmount: margin.gst, costOfGoods: 19845 }]
  });

  assert.equal(summary.grossRevenue, saleAfterDiscount);
  assert.equal(summary.profit, margin.profitAfterOutputGst);
});

test('recalculates old return profit adjustments from the source invoice snapshot', () => {
  const invoice = {
    invoiceNo: 'ALZ-EST-0336',
    items: [{ qty: 1, total: 22250, taxable: 18855.93, gstAmount: 3394.07, costOfGoods: 19845, purchaseGstRate: 18, buyPriceIncludesGst: true, inputTaxCreditClaimed: true }],
    returnTransactions: [{ type: 'refund', status: 'completed', originalItemIndex: 0, quantity: 1, originalUnitProfit: 5432.21, originalUnitTaxableCost: 16817.8, restocked: true }]
  };

  assert.equal(getReturnProfitBasis([invoice], { invoiceNo: invoice.invoiceNo, originalItemIndex: 0, quantity: 1 }).unitProfit, 5432.2);
  assert.equal(sumReturnProfitAdjustments([invoice]), 5432.2);
});
