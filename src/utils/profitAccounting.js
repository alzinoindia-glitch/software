import { applySaleDiscount, getSalePriceBreakdown } from './gstPricing.js';
import { getCompleteSupplierAllocationCost, getInvoiceItemProfitCostForProfit } from './supplierAccounting.js';

const amount = value => {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
};
const roundMoney = value => Math.round((amount(value) + Number.EPSILON) * 100) / 100;
const hasValue = value => value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value));

// POS's live estimate is a gross sale margin: final amount charged minus the
// purchase cost recorded for the sold units. Keep the calculation centralized
// so discounts and positive/negative signs are handled consistently.
export const getGrossSaleProfit = (finalSaleAmount, purchaseCost) =>
  roundMoney(amount(finalSaleAmount) - amount(purchaseCost));

const getLineSaleBreakdown = (item, invoice) => {
  const quantity = Math.max(0, amount(item?.qty));
  const gross = hasValue(item?.total)
    ? Math.max(0, amount(item.total))
    : Math.max(0, amount(item?.rate) * quantity);

  // Older cash memos could carry GST-split fields from the POS even though
  // the invoice was explicitly marked Non-GST. Their billed amount is the
  // gross sale value; do not reuse a stale taxable/GST split for profit.
  if (invoice?.isNonGst === true) return { gross, taxable: gross, gst: 0 };

  // New invoices persist this exact post-discount tax split. Keep it as the
  // source of truth instead of deriving GST a second time from the grand total.
  if (hasValue(item?.taxable)) {
    const taxable = Math.max(0, amount(item.taxable));
    const gst = hasValue(item?.gstAmount) ? Math.max(0, amount(item.gstAmount)) : Math.max(0, gross - taxable);
    return { gross: hasValue(item?.total) ? gross : roundMoney(taxable + gst), taxable, gst };
  }

  const gstRate = Math.max(0, amount(item?.gstRate));
  const isGst = !invoice?.isNonGst && item?.isGst !== false && gstRate > 0;
  const includesGst = hasValue(item?.total)
    ? true
    : (typeof item?.priceIncludesGst === 'boolean' ? item.priceIncludesGst : invoice?.priceIncludesGst !== false);
  return getSalePriceBreakdown(gross, 1, gstRate, includesGst, isGst);
};

const hasRecordedPurchaseCost = (item, _invoice) => hasValue(item?.profitCostOfGoods)
  || hasValue(item?.profitCostPerUnit)
  || hasValue(item?.buyCostBase)
  || hasValue(item?.costOfGoods)
  || (item?.soldUnitRecords || []).some(unit => hasValue(unit?.purchaseCost)
    || hasValue(unit?.purchaseCostEntered)
    || hasValue(unit?.unitRecord?.purchaseCost)
    || hasValue(unit?.unitRecord?.purchaseCostEntered))
  || getCompleteSupplierAllocationCost(item) !== null
  // `buyPrice` on an invoice line is the sale-time cost snapshot. When legacy
  // GST metadata is absent, keep it as gross cost (no ITC deduction) rather
  // than hiding known cost or borrowing today's inventory price.
  || hasValue(item?.buyPrice);

const isMarginSchemeLine = (item, invoice, itemCount) => item?.isUsedMobileMarginScheme === true
  || (invoice?.isUsedMobileMarginScheme === true && (
    itemCount === 1 || String(item?.category || '').trim().toLowerCase() === 'used mobiles'
  ));

/**
 * Summarize the sale-minus-recorded-cost margin while keeping taxable revenue
 * and GST available as separate fields. Missing cost data stays unknown.
 * Historical summaries use saved sale-time line/cost snapshots and never
 * mutate the stored invoice.
 */
export const getInvoiceProfitSummary = (invoice = {}) => {
  const items = Array.isArray(invoice.items) ? invoice.items : [];
  const sourceLines = items.map(item => getLineSaleBreakdown(item, invoice));
  const grossBeforeDiscount = sourceLines.reduce((sum, line) => sum + line.gross, 0);
  const discount = invoice.discountIncludedInTaxBreakdown === true
    ? 0
    : Math.min(grossBeforeDiscount, Math.max(0, amount(invoice.discount)));
  const storedTaxTotal = ['cgstTotal', 'sgstTotal', 'igstTotal']
    .filter(key => hasValue(invoice[key]))
    .reduce((sum, key) => sum + Math.max(0, amount(invoice[key])), 0);
  const sourceTaxTotal = sourceLines.reduce((sum, line) => sum + line.gst, 0);
  const storedTaxMatchesLines = ['cgstTotal', 'sgstTotal', 'igstTotal'].some(key => hasValue(invoice[key]))
    && Math.abs(storedTaxTotal - sourceTaxTotal) <= 0.02;
  const legacyDiscountTotalsReconcile = hasValue(invoice.grandTotal)
    && discount <= sourceLines.reduce((sum, line) => sum + line.taxable, 0)
    && Math.abs(amount(invoice.grandTotal) - (grossBeforeDiscount - discount)) <= 0.03;
  const discountOutsideTaxBreakdown = invoice.discountIncludedInTaxBreakdown !== true
    && discount > 0
    && storedTaxMatchesLines
    && legacyDiscountTotalsReconcile;
  const discountedLines = discountOutsideTaxBreakdown
    ? (() => {
      const grossTotal = sourceLines.reduce((sum, line) => sum + line.gross, 0);
      return sourceLines.map(line => {
        const lineDiscount = grossTotal > 0 ? discount * line.gross / grossTotal : 0;
        const taxable = roundMoney(Math.max(0, line.taxable - lineDiscount));
        return { ...line, taxable, gross: roundMoney(taxable + line.gst) };
      });
    })()
    : applySaleDiscount(sourceLines, discount);
  const lines = discountedLines.map((line, index) => {
    const item = items[index];
    const costKnown = hasRecordedPurchaseCost(item, invoice);
    const marginScheme = isMarginSchemeLine(item, invoice, items.length);
    const cost = costKnown ? roundMoney(getInvoiceItemProfitCostForProfit(item, { marginScheme })) : null;
    const recordedProfit = hasValue(item?.profit) ? roundMoney(item.profit) : null;
    const revenue = marginScheme ? roundMoney(line.gross - line.gst) : line.taxable;
    const profitRevenue = marginScheme ? roundMoney(line.gross - line.gst) : line.gross;
    const profit = cost !== null ? roundMoney(profitRevenue - cost) : recordedProfit;
    return {
      item,
      revenue: roundMoney(revenue),
      profitRevenue: roundMoney(profitRevenue),
      gst: roundMoney(line.gst),
      gross: roundMoney(line.gross),
      cost,
      profit,
      marginPct: profit !== null && profitRevenue > 0 ? profit / profitRevenue * 100 : null
    };
  });

  const revenue = roundMoney(lines.reduce((sum, line) => sum + line.revenue, 0));
  const completeProfitCoverage = lines.every(line => line.profit !== null);
  const repairProfit = hasValue(invoice.totalProfit) ? amount(invoice.totalProfit) : null;
  const savedProfit = hasValue(invoice.totalProfit) ? roundMoney(invoice.totalProfit) : null;
  const profit = invoice.isRepairInvoice
    ? repairProfit
    : (completeProfitCoverage && lines.length
      ? roundMoney(lines.reduce((sum, line) => sum + line.profit, 0))
      : savedProfit);
  const cost = lines.length && lines.every(line => line.cost !== null)
    ? roundMoney(lines.reduce((sum, line) => sum + line.cost, 0))
    : null;
  const costCoverageComplete = lines.every(line => line.cost !== null)
    && !(invoice.isRepairInvoice && items.some(item => item?.costCoverage && item.costCoverage !== 'Complete'));
  const grossRevenue = lines.length ? roundMoney(lines.reduce((sum, line) => sum + line.gross, 0)) : roundMoney(invoice.grandTotal);

  return {
    revenue: lines.length ? revenue : roundMoney(hasValue(invoice.taxableAmount) ? invoice.taxableAmount : invoice.grandTotal),
    grossRevenue,
    cost,
    profit,
    marginPct: profit !== null && costCoverageComplete && grossRevenue > 0 ? profit / grossRevenue * 100 : null,
    lines,
    costCoverageComplete
  };
};

export const getInvoiceLineProfit = (invoice, lineIndex) =>
  getInvoiceProfitSummary(invoice).lines[Number(lineIndex)]?.profit ?? null;
