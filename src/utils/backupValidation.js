const COLLECTION_KEYS = [
  'inventory', 'invoices', 'usedPurchases', 'repairJobs', 'customers',
  'suppliers', 'expenses', 'warrantyClaims', 'cloudRecoveryDrafts', 'customTechnicians'
];

export const validateBackupPayload = payload => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { valid: false, reason: 'The file is not a backup object.' };
  if (!Array.isArray(payload.inventory) || !Array.isArray(payload.invoices)) {
    return { valid: false, reason: 'The file is missing the inventory or invoice list.' };
  }
  for (const key of COLLECTION_KEYS) {
    if (payload[key] !== undefined && !Array.isArray(payload[key])) {
      return { valid: false, reason: `The ${key} section is not a valid list.` };
    }
  }
  if (payload.shopConfig !== undefined && (!payload.shopConfig || typeof payload.shopConfig !== 'object' || Array.isArray(payload.shopConfig))) {
    return { valid: false, reason: 'The shop settings section is invalid.' };
  }
  if (payload.customTaxonomy !== undefined && (!payload.customTaxonomy || typeof payload.customTaxonomy !== 'object' || Array.isArray(payload.customTaxonomy))) {
    return { valid: false, reason: 'The product options section is invalid.' };
  }
  return { valid: true };
};
