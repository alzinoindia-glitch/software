// Normalize common invoice formatting differences, e.g. E-INV/0855/26-27,
// 855/26-27, and 855 26 27, so a recovered bill is not counted twice.
export const normalizeSupplierInvoiceNumber = value => String(value || '')
  .trim()
  .toUpperCase()
  .replace(/^(?:E\s*[-/]?\s*INV(?:OICE)?|INV(?:OICE)?)\s*[-/#:]*/i, '')
  .split(/[^A-Z0-9]+/)
  .filter(Boolean)
  .map(segment => /^\d+$/.test(segment) ? (segment.replace(/^0+(?=\d)/, '') || '0') : segment)
  .join('/');
