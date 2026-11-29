export const parseSupplierIdentifierList = value => String(value || '')
  .split(/[\n,;\t]+/)
  .map(identifier => identifier.trim())
  .filter(Boolean);

export const normalizeSupplierLineIdentifiers = (line, imeiTracked) => imeiTracked
  ? { ...line, identifiers: [], imei1Values: [...(line?.imei1Values?.length ? line.imei1Values : (line?.identifiers || []))] }
  : { ...line, identifiers: [...(line?.identifiers?.length ? line.identifiers : (line?.imei1Values || []))], imei1Values: [] };

export const getSupplierLineIdentifiers = (line, imeiTracked) => imeiTracked
  ? [...(line?.imei1Values || []), ...(line?.imei2Values || [])]
  : [...(line?.identifiers || [])];

export const validateSupplierLineIdentifiers = ({ line, quantity, imeiTracked, existingIdentifiers = [] }) => {
  const first = imeiTracked ? (line?.imei1Values || []) : (line?.identifiers || []);
  const second = imeiTracked ? (line?.imei2Values || []) : [];
  if (first.length > quantity || second.length > quantity) return 'More identifiers were entered than units received.';
  const all = [...first, ...second].map(value => String(value).trim()).filter(Boolean);
  const normalized = all.map(value => value.toLowerCase());
  if (new Set(normalized).size !== normalized.length) return 'An identifier is repeated on this bill.';
  const existing = new Set(existingIdentifiers.map(value => String(value).trim().toLowerCase()).filter(Boolean));
  const duplicate = all.find(value => existing.has(value.toLowerCase()));
  if (duplicate) return 'Identifier ' + duplicate + ' already exists in inventory.';
  return '';
};
