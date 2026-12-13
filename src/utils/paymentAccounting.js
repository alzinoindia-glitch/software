import { isDateInReportRange } from './returnAccounting.js';
import { normalizeBusinessDate } from './dateUtils.js';

const amount = value => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
};

const dateOnly = normalizeBusinessDate;

const paymentBucket = method => {
  const value = String(method || '').trim().toLowerCase();
  if (value.includes('cash')) return 'cash';
  if (value.includes('upi') || value.includes('qr')) return 'upi';
  if (value.includes('card')) return 'card';
  return 'other';
};

const legacyPaidAmount = invoice => {
  if (invoice?.paidAmount !== undefined && invoice?.paidAmount !== null && invoice?.paidAmount !== '') return amount(invoice.paidAmount);
  if (invoice?.emiDetails) return amount(invoice.emiDetails.downPayment);
  if (String(invoice?.paymentMode || '').toLowerCase().includes('khata')) return 0;
  if (String(invoice?.paymentStatus || '').toLowerCase().includes('partial')) {
    return amount(invoice.advancePaid) + (invoice.payments || []).reduce((sum, payment) => sum + amount(payment.amount), 0);
  }
  return amount(invoice?.grandTotal);
};

/**
 * Return dated receipts by tender, keeping later Khata collections on the day
 * they were received. Legacy invoices without payment rows use the invoice date.
 */
export const getInvoicePaymentEntries = (invoice = {}) => {
  const paid = legacyPaidAmount(invoice);
  if (!paid) return [];

  const recorded = (Array.isArray(invoice.payments) ? invoice.payments : [])
    .map(payment => ({
      amount: amount(payment?.amount),
      method: payment?.mode || payment?.paymentMode || '',
      date: dateOnly(payment?.date) || dateOnly(invoice.date),
    }))
    .filter(payment => payment.amount > 0);
  const recordedTotal = recorded.reduce((sum, payment) => sum + payment.amount, 0);
  const scale = recordedTotal > paid && recordedTotal > 0 ? paid / recordedTotal : 1;
  const entries = recorded.map(payment => ({ ...payment, amount: payment.amount * scale }));
  const initialPaid = Math.max(0, paid - Math.min(paid, recordedTotal));

  if (initialPaid > 0) {
    if (invoice.splitDetails) {
      const cash = amount(invoice.splitDetails.cashAmount);
      const upi = amount(invoice.splitDetails.upiAmount);
      const splitTotal = cash + upi;
      if (splitTotal > 0) {
        entries.push({ amount: initialPaid * cash / splitTotal, method: 'Cash', date: dateOnly(invoice.date) });
        entries.push({ amount: initialPaid * upi / splitTotal, method: 'UPI', date: dateOnly(invoice.date) });
      } else {
        entries.push({ amount: initialPaid, method: 'Other', date: dateOnly(invoice.date) });
      }
    } else {
      const mode = invoice.emiDetails?.downPaymentMode
        || (String(invoice.paymentMode || '').startsWith('Advance') ? invoice.payments?.[0]?.mode : '')
        || invoice.paymentMode
        || 'Other';
      entries.push({ amount: initialPaid, method: mode, date: dateOnly(invoice.date) });
    }
  }
  return entries.filter(entry => entry.amount > 0 && entry.date);
};

export const getCollectedPaymentTotals = (invoices = [], datePredicate = () => true) => {
  const totals = { total: 0, cash: 0, upi: 0, card: 0, other: 0 };
  (invoices || []).forEach(invoice => {
    getInvoicePaymentEntries(invoice).filter(entry => datePredicate(entry.date, entry, invoice)).forEach(entry => {
      const bucket = paymentBucket(entry.method);
      totals[bucket] += entry.amount;
      totals.total += entry.amount;
    });
  });
  return Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, Math.round((value + Number.EPSILON) * 100) / 100]));
};

export const getReportDatePredicate = (dateFilter, today, month) => date =>
  isDateInReportRange(date, dateFilter, today, month);

export const normalizeReportDate = dateOnly;
