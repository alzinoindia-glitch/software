export const normalizeSupplierName = value => String(value || '')
  .toLowerCase()
  .replace(/\b(private limited|pvt ltd|limited|ltd)\b/g, ' ')
  .replace(/[^a-z0-9]/g, '');

export const normalizeSupplierPhone = value => {
  const digits = String(value || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10) return digits;
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(-10);
  if ((digits.length === 12 && digits.startsWith('91')) || (digits.length === 14 && digits.startsWith('0091'))) {
    return digits.slice(-10);
  }
  return null;
};

export const validateSupplierDetails = supplier => {
  if (!String(supplier?.name || '').trim()) return 'Enter the supplier business name.';
  if (normalizeSupplierPhone(supplier?.phone) === null) return 'Enter a valid 10-digit phone, or leave it blank.';
  return '';
};

export const findDuplicateSupplier = (suppliers = [], candidate = {}, excludedId = '') => {
  const candidateName = normalizeSupplierName(candidate.name);
  const candidateCity = normalizeSupplierName(candidate.city);
  const candidateGstin = String(candidate.gstin || '').replace(/[^a-z0-9]/gi, '').toUpperCase();
  const candidatePhone = normalizeSupplierPhone(candidate.phone);

  return suppliers.find(supplier => {
    if (String(supplier.id) === String(excludedId)) return false;
    const existingGstin = String(supplier.gstin || '').replace(/[^a-z0-9]/gi, '').toUpperCase();
    const existingPhone = normalizeSupplierPhone(supplier.phone);
    if (candidateGstin && existingGstin && candidateGstin === existingGstin) return true;
    if (candidatePhone && existingPhone && candidatePhone === existingPhone) return true;

    const existingName = normalizeSupplierName(supplier.name);
    const existingCity = normalizeSupplierName(supplier.city);
    return Boolean(candidateName && existingName === candidateName &&
      (!candidateCity || !existingCity || existingCity === candidateCity));
  }) || null;
};
