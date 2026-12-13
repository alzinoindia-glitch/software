import { getSalePriceBreakdown } from './gstPricing.js';
import { getInvoiceProfitSummary } from './profitAccounting.js';
import { normalizeBusinessDate } from './dateUtils.js';

export const getInvoiceTransactions = (invoices = [], predicate = () => true) => invoices.flatMap((invoice) =>
  (invoice.returnTransactions || [])
    .filter((entry) => entry.status !== 'voided' && predicate(entry, invoice))
    .map((entry) => ({
      ...entry,
      invoiceNo: invoice.invoiceNo,
      customerName: invoice.customerName,
      paymentMode: invoice.paymentMode,
      isRefurbishedResale: invoice.isRefurbishedResale,
      isUsedMobileMarginScheme: invoice.isUsedMobileMarginScheme,
      isRepairInvoice: invoice.isRepairInvoice,
      repairJobRef: invoice.repairJobRef,
    }))
);

export const getInvoiceReturns = (invoices = [], predicate = () => true) =>
  getInvoiceTransactions(invoices, (entry, invoice) => entry.type === 'refund' && predicate(entry, invoice));

export const sumRefunds = (invoices = [], predicate = () => true, methodPredicate = () => true) =>
  getInvoiceReturns(invoices, predicate)
    .filter((entry) => methodPredicate(entry.refundMethod || ''))
    .reduce((sum, entry) => sum + Number(entry.refundAmount || 0), 0);

// Recompute a return's original per-unit profit from the immutable source
// invoice whenever its saved line snapshots include enough purchase data.
// Legacy transaction snapshots remain a fallback when the source is incomplete.
export const getReturnProfitBasis = (invoices = [], entry = {}) => {
  const invoice = invoices.find(row => String(row.invoiceNo) === String(entry.invoiceNo));
  const index = Number(entry.originalItemIndex);
  const line = Number.isInteger(index) ? getInvoiceProfitSummary(invoice).lines[index] : null;
  const quantity = Math.max(1, Number(line?.item?.qty) || Number(entry.quantity) || 1);
  if (line) {
    const savedTaxableValue = Number(line.item?.taxable);
    return {
      unitProfit: line.profit !== null && line.profit !== undefined ? line.profit / quantity : Number(entry.originalUnitProfit || 0),
      unitCost: line.cost !== null && line.cost !== undefined ? line.cost / quantity : Number(entry.originalUnitTaxableCost ?? entry.originalUnitCost ?? 0),
      unitRevenue: (line.profitRevenue ?? line.revenue) / quantity,
      unitTaxableValue: Number.isFinite(savedTaxableValue) ? savedTaxableValue / quantity : line.revenue / quantity
    };
  }
  const fallbackRevenue = entry.originalUnitTaxablePaid !== undefined
    ? Number(entry.originalUnitTaxablePaid || 0)
    : getSalePriceBreakdown(Number(entry.originalUnitPaid || 0), 1, entry.originalGstRate || 0, entry.originalPriceIncludesGst !== false, !entry.originalIsNonGst).taxable;
  return {
    unitProfit: Number(entry.originalUnitProfit || 0),
    unitCost: Number(entry.originalUnitTaxableCost ?? entry.originalUnitCost ?? 0),
    unitRevenue: Math.max(0, Number(entry.originalUnitPaid) || 0),
    unitTaxableValue: Number(entry.originalUnitTaxablePaid ?? fallbackRevenue)
  };
};

export const getRetainedProfitRevenue = (invoices = [], entry = {}) => {
  const invoice = invoices.find(row => String(row.invoiceNo) === String(entry.invoiceNo));
  const index = Number(entry.originalItemIndex);
  const line = Number.isInteger(index) ? getInvoiceProfitSummary(invoice).lines[index] : null;
  const retainedGross = Number(entry.retainedGrossAmount ?? (
    entry.returnValue !== undefined && entry.returnAllowance !== undefined
      ? Math.max(0, Number(entry.returnValue || 0) - Number(entry.returnAllowance || 0))
      : entry.retainedTaxableAmount || 0
  ));
  if (line && line.gross > 0 && line.profitRevenue !== undefined) {
    return retainedGross * line.profitRevenue / line.gross;
  }
  return retainedGross;
};

export const sumReturnProfitAdjustments = (invoices = [], predicate = () => true) =>
  getInvoiceReturns(invoices, predicate).reduce((sum, entry) => {
    const qty = Number(entry.quantity || 0);
    const { unitProfit, unitCost } = getReturnProfitBasis(invoices, entry);
    const profit = unitProfit * qty;
    const cost = unitCost * qty;
    return sum + profit + (entry.restocked ? 0 : cost) - getRetainedProfitRevenue(invoices, entry);
  }, 0);

export const sumReplacementRevenueAdjustments = (invoices = [], predicate = () => true) =>
  getInvoiceTransactions(invoices, (entry) => entry.type === 'replacement' && predicate(entry))
    .reduce((sum, entry) => sum + Number(entry.replacement?.valueDifference || 0), 0);

// Net sales exclude output GST. New return records persist the taxable unit
// value; older records fall back to their recorded return value.
export const sumReturnTaxableRevenueAdjustments = (invoices = [], predicate = () => true) =>
  getInvoiceReturns(invoices, predicate).reduce((sum, entry) => {
    const quantity = Math.max(0, Number(entry.quantity) || 0);
    const { unitTaxableValue } = getReturnProfitBasis(invoices, entry);
    const taxableValue = unitTaxableValue * quantity;
    return sum - taxableValue + Number(entry.retainedTaxableAmount || 0);
  }, 0);

export const sumReplacementTaxableRevenueAdjustments = (invoices = [], predicate = () => true) =>
  getInvoiceTransactions(invoices, entry => entry.type === 'replacement' && predicate(entry))
    .reduce((sum, entry) => {
      const quantity = Math.max(0, Number(entry.quantity) || 0);
      const replacements = entry.replacements || (entry.replacement ? [entry.replacement] : []);
      const replacementRevenue = replacements.length
        ? replacements.reduce((rowSum, line) => rowSum + (line.unitTaxablePrice !== undefined
          ? Number(line.unitTaxablePrice || 0) * Math.max(0, Number(line.quantity) || 0)
          : getSalePriceBreakdown(Number(line.unitPrice || 0), Number(line.quantity || 0), line.gstRate || 0, line.priceIncludesGst !== false, true).taxable), 0)
        : Number(entry.replacement?.valueDifference || 0);
      const originalRevenue = entry.originalUnitTaxablePaid !== undefined
        ? Number(entry.originalUnitTaxablePaid || 0) * quantity
        : getSalePriceBreakdown(Number(entry.originalUnitPaid || 0) * quantity, 1, entry.originalGstRate || 0, entry.originalPriceIncludesGst !== false, !entry.originalIsNonGst).taxable;
      return sum + replacementRevenue - originalRevenue + Number(entry.retainedTaxableAmount || 0);
    }, 0);

export const sumReplacementProfitAdjustments = (invoices = [], predicate = () => true) =>
  getInvoiceTransactions(invoices, (entry) => entry.type === 'replacement' && predicate(entry))
    .reduce((sum, entry) => {
      const replacements = entry.replacements || (entry.replacement ? [entry.replacement] : []);
      const replacementProfit = replacements.reduce((rowSum, row) => rowSum + Number(row.unitProfit || 0) * Number(row.quantity || 0), 0);
      const { unitProfit } = getReturnProfitBasis(invoices, entry);
      return sum + replacementProfit - unitProfit * Number(entry.quantity || 0) + getRetainedProfitRevenue(invoices, entry);
    }, 0);

export const sumReplacementSettlement = (invoices = [], predicate = () => true, methodPredicate = () => true) =>
  getInvoiceTransactions(invoices, (entry) => entry.type === 'replacement' && predicate(entry))
    .reduce((sum, entry) => {
      const settlement = entry.settlement || {};
      if (settlement.direction === 'refund' && Number(entry.refundPendingAmount) > 0) return sum;
      if (!methodPredicate(settlement.method || '', settlement.direction || '', entry)) return sum;
      if (settlement.direction === 'collect') return sum + Number(settlement.amount || 0);
      if (settlement.direction === 'refund') return sum - Number(settlement.amount || 0);
      return sum;
    }, 0);

/** Total customer refund liabilities that have not yet been paid. */
export const sumPendingRefundLiabilities = (invoices = [], predicate = () => true) =>
  getInvoiceTransactions(invoices, entry => (entry.type === 'refund' || entry.type === 'replacement') && predicate(entry))
    .reduce((sum, entry) => sum + Math.max(0, Number(entry.refundPendingAmount) || 0), 0);

export const isDateInReportRange = (date, dateFilter, todayStr, currentMonthStr) => {
  const businessDate = normalizeBusinessDate(date);
  if (dateFilter === 'today') return businessDate === todayStr;
  if (dateFilter === 'month') return businessDate.startsWith(currentMonthStr);
  return true;
};

/** Apply returned invoice credit and any new exchange debt to a customer ledger. */
export const applyReturnKhataAdjustment = (customer, { outstandingCleared = 0, newKhataDue = 0, entry = null } = {}) => {
  const cleared = Math.max(0, Number(outstandingCleared) || 0);
  const added = Math.max(0, Number(newKhataDue) || 0);
  return {
    ...customer,
    balanceDue: Math.max(0, (Number(customer?.balanceDue) || 0) - cleared) + added,
    ...(added > 0 && entry ? { khataEntries: [entry, ...(customer?.khataEntries || [])] } : {})
  };
};

/** Bank/UPI refunds need a traceable reference before the return is finalized. */
export const requiresReturnRefundReference = ({ action = '', direction = '', amount = 0, method = '' } = {}) => {
  const refundAmount = Math.max(0, Number(amount) || 0);
  const isRefund = action === 'refund' || (action === 'replacement' && direction === 'refund');
  return isRefund && refundAmount > 0 && ['UPI', 'Bank transfer'].includes(String(method));
};

/** Keep an exchange refund payable visible until the customer is paid. */
export const getReplacementRefundPaymentFields = ({ direction = '', amount = 0, method = '', reference = '' } = {}) => {
  const refundAmount = Math.max(0, Number(amount) || 0);
  if (direction !== 'refund' || refundAmount <= 0) return {};
  const pending = method === 'Khata (pay later)';
  return {
    amount: refundAmount,
    method: String(method || ''),
    reference: String(reference || '').trim(),
    paidAmount: pending ? 0 : refundAmount,
    pendingAmount: pending ? refundAmount : 0,
    status: pending ? 'pending' : 'paid'
  };
};
