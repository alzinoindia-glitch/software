export const inventoryLastGoodKey = organizationId => `ALZINO_ERP_INVENTORY_LAST_GOOD_${organizationId || 'LOCAL'}`;

export const countValidInventoryProducts = snapshot => (
  Array.isArray(snapshot) ? snapshot.filter(item => item?.id && item?.name).length : 0
);

export const shouldPreserveInventorySnapshot = (savedSnapshot, incomingSnapshot) => {
  if (!Array.isArray(incomingSnapshot)) return true;
  const savedCount = countValidInventoryProducts(savedSnapshot);
  const incomingCount = countValidInventoryProducts(incomingSnapshot);
  if (savedCount > 0 && incomingCount === 0) return true;
  return savedCount >= 20 && incomingCount < savedCount * 0.5;
};

export const readLastGoodInventorySnapshot = (storage = globalThis.localStorage, organizationId = null) => {
  try {
    const snapshot = JSON.parse(storage?.getItem(inventoryLastGoodKey(organizationId)) || 'null');
    return countValidInventoryProducts(snapshot) > 0 ? snapshot : null;
  } catch {
    return null;
  }
};

export const saveLastGoodInventorySnapshot = (snapshot, storage = globalThis.localStorage, organizationId = null) => {
  if (countValidInventoryProducts(snapshot) === 0 || !storage) return false;
  const previous = readLastGoodInventorySnapshot(storage, organizationId);
  if (previous && shouldPreserveInventorySnapshot(previous, snapshot)) return false;
  try {
    storage.setItem(inventoryLastGoodKey(organizationId), JSON.stringify(snapshot));
    return true;
  } catch {
    return false;
  }
};
