const getArrayItemKey = (item, fieldName) => {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const recordId = item.id ?? item.invoiceNo ?? item.jobId ?? item.voucherNo ?? item.claimId ?? item.code;
  if (recordId !== undefined && recordId !== null && recordId !== '') return `record:${recordId}`;

  if (fieldName === 'units') {
    const unitId = item.unitId ?? item.barcode ?? item.imei1 ?? item.serialNumber;
    return unitId ? `unit:${unitId}` : null;
  }
  if (fieldName === 'supplierPurchases') {
    return item.billId ? `supplier-bill:${item.billId}` : null;
  }
  if (fieldName === 'locations') {
    const rack = String(item.rack || '').trim().toUpperCase();
    const bin = String(item.bin || '').trim().toUpperCase();
    return rack || bin ? `location:${rack}:${bin}` : null;
  }
  if (fieldName === 'lines') {
    return item.lineId ? `line:${item.lineId}` : null;
  }
  return null;
};

const mergePrimitiveArrays = (cloud, local) => {
  const merged = [];
  const seen = new Set();
  for (const value of [...cloud, ...local]) {
    const key = `${typeof value}:${String(value)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(value);
  }
  return merged;
};

/** Merge cloud and local snapshots without duplicating identifiable stock units or receipts. */
export const mergeCloudPayloads = (cloud, local, fieldName = '') => {
  if (Array.isArray(cloud) && Array.isArray(local)) {
    const primitiveList = [...cloud, ...local].every(value => value === null || ['string', 'number', 'boolean'].includes(typeof value));
    if (primitiveList) {
      return ['imeis', 'serialNumbers', 'barcodes', 'identifiers'].includes(fieldName)
        ? mergePrimitiveArrays(cloud, local)
        : [...cloud, ...local];
    }

    const cloudById = new Map();
    const unkeyedCloud = [];
    cloud.forEach((item, index) => {
      const key = getArrayItemKey(item, fieldName);
      if (key) cloudById.set(key, item);
      else unkeyedCloud.push({ key: `cloud:${index}`, item });
    });

    const localOnly = [];
    local.forEach((item, index) => {
      const key = getArrayItemKey(item, fieldName);
      if (!key) {
        localOnly.push({ key: `local:${index}`, item });
      } else if (cloudById.has(key)) {
        cloudById.set(key, mergeCloudPayloads(cloudById.get(key), item));
      } else {
        localOnly.push({ key, item });
      }
    });

    return [...cloudById.values(), ...unkeyedCloud.map(entry => entry.item), ...localOnly.map(entry => entry.item)];
  }

  if (cloud && local && typeof cloud === 'object' && typeof local === 'object' && !Array.isArray(cloud) && !Array.isArray(local)) {
    const merged = { ...local, ...cloud };
    for (const field of Object.keys(local)) {
      if (Object.prototype.hasOwnProperty.call(cloud, field)) {
        merged[field] = mergeCloudPayloads(cloud[field], local[field], field);
      }
    }
    return merged;
  }

  // Keep the latest cloud scalar when both devices changed it. The full local
  // snapshot is archived separately before this merge is applied.
  return cloud === undefined ? local : cloud;
};
