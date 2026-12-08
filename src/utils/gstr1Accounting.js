const hasAmount = value => value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value));

export const isNonGstInvoice = invoice => invoice?.isNonGst === true
  || String(invoice?.invoiceNo || '').startsWith('ALZ-EST-')
  || String(invoice?.invoiceType || '').toLowerCase().includes('non-gst');

export const getInvoiceTaxableAmount = invoice => {
  if (hasAmount(invoice?.taxableAmount)) return Math.max(0, Number(invoice.taxableAmount));
  if (hasAmount(invoice?.subtotal)) return Math.max(0, Number(invoice.subtotal));
  return (invoice?.items || []).reduce((sum, item) => {
    if (hasAmount(item?.taxable)) return sum + Math.max(0, Number(item.taxable));
    if (hasAmount(item?.total)) return sum + Math.max(0, Number(item.total));
    return sum + Math.max(0, Number(item?.rate || 0) * Number(item?.qty || 0));
  }, 0);
};

export const splitGstr1Invoices = invoices => {
  const nonGstInvoices = (invoices || []).filter(isNonGstInvoice);
  const gstInvoices = (invoices || []).filter(invoice => !isNonGstInvoice(invoice));
  const b2bInvoices = gstInvoices.filter(invoice => String(invoice?.customerGstin || '').trim().length >= 10);
  const b2bSet = new Set(b2bInvoices);
  return {
    gstInvoices,
    b2bInvoices,
    b2cInvoices: gstInvoices.filter(invoice => !b2bSet.has(invoice)),
    nonGstInvoices
  };
};

export const getItemTaxableAmount = item => hasAmount(item?.taxable)
  ? Math.max(0, Number(item.taxable))
  : hasAmount(item?.total)
    ? Math.max(0, Number(item.total))
    : Math.max(0, Number(item?.rate || 0) * Number(item?.qty || 0));
