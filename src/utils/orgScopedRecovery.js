export const orgScopedRecoveryKey = organizationId => `ALZINO_ERP_ORG_RECOVERY_${String(organizationId || '').trim()}`;

const getStorageEntries = (domain, value) => {
  if (domain === 'CUSTOM_TECHNICIANS') return [['ALZINO_CUSTOM_TECHNICIANS', value]];
  if (domain === 'CUSTOM_TAXONOMY') return [
    ['ALZINO_CUSTOM_CATEGORIES', value?.categories ?? []],
    ['ALZINO_CUSTOM_BRANDS_BY_CAT', value?.brandsByCategory ?? {}],
    ['ALZINO_CUSTOM_SUBCATEGORIES_BY_CAT', value?.subcategoriesByCategory ?? {}]
  ];
  return [[`ALZINO_ERP_${domain}`, value]];
};

const isValidJson = value => {
  try { JSON.parse(value); return true; } catch { return false; }
};

/** Restore only absent/corrupt local keys from a backup belonging to this shop. */
export const restoreMissingOrgRecoveryData = ({ snapshot, organizationId, storage, keys = [] } = {}) => {
  if (!snapshot || !organizationId || String(snapshot.organizationId) !== String(organizationId) || !snapshot.domains || !storage) return [];
  const restored = [];
  for (const key of keys) {
    const value = snapshot.domains[key];
    if (value === undefined) continue;
    let domainRestored = false;
    for (const [storageKey, storageValue] of getStorageEntries(key, value)) {
      let localValue;
      try { localValue = storage.getItem(storageKey); } catch { continue; }
      if (localValue !== null && isValidJson(localValue)) continue;
      try {
        storage.setItem(storageKey, JSON.stringify(storageValue));
        domainRestored = true;
      } catch {}
    }
    if (domainRestored) restored.push(key);
  }
  return restored;
};
