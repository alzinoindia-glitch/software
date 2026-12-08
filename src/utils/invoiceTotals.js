const hasAmount = value => value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value));

export const getInvoiceSubtotalBeforeDiscount = invoice => {
  if (hasAmount(invoice?.subtotalBeforeDiscount)) return Math.max(0, Number(invoice.subtotalBeforeDiscount));
  if (hasAmount(invoice?.subtotal)) return Math.max(0, Number(invoice.subtotal));
  const total = Math.max(0, Number(invoice?.grandTotal) || 0);
  const discount = Math.max(0, Number(invoice?.discount) || 0);
  return Math.max(0, total + discount);
};
