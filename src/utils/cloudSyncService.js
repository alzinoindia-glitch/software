import { getSupabaseClient, isSupabaseConfigured } from './supabaseClient';
import { getAuthenticatorIdentity } from './authenticatorSession';
import { clearSsdIndexedDb, loadFromSsdIndexedDb, saveToSsdIndexedDb } from './syncAndStorageEngine';
import { clearAllProductImages, syncAllProductImagesToCloud, getPublishedProductImageUrls, getPublicProductImageUrlFromSignedUrl } from './productImageStore';
import { getProductSellingPrice, isProductEligibleForStorefront } from './storefrontProductRules';
import { sanitizePublicSpecifications } from './productSpecifications';
import { resolveCloudSnapshot } from './cloudSyncSnapshot';
import { prepareCloudOverwriteWithFallback } from './cloudRecovery';
import { getCloudSyncMessage } from './cloudSyncMessages';
import { countValidInventoryProducts, inventoryLastGoodKey, readLastGoodInventorySnapshot, saveLastGoodInventorySnapshot, shouldPreserveInventorySnapshot } from './inventorySnapshotSafety';

const STORE_STATE_TABLE = 'store_state';

const KEY_TO_DOMAIN = {
  INVENTORY: 'inventory',
  INVOICES: 'invoices',
  CUSTOMERS: 'customers',
  REPAIR_JOBS: 'repairJobs',
  USED_PURCHASES: 'usedPurchases',
  SUPPLIERS: 'suppliers',
  EXPENSES: 'expenses',
  WARRANTY_CLAIMS: 'warrantyClaims',
  SHOP_CONFIG: 'shopConfig',
  CUSTOM_TAXONOMY: 'customTaxonomy',
  CUSTOM_TECHNICIANS: 'customTechnicians'
};

const DOMAIN_TO_KEY = Object.fromEntries(Object.entries(KEY_TO_DOMAIN).map(([key, domain]) => [domain, key]));
const SYNC_KEYS = Object.keys(KEY_TO_DOMAIN);
const debounceTimers = {};
const lastCloudPayloads = new Map();
const versionByScope = new Map();
const pendingCloudWrites = new Map();
const conflictedDomains = new Set();
const retryTimers = {};
let recoveryRetryTimer = null;
const scopeKey = (orgId, key) => `${orgId}:${KEY_TO_DOMAIN[key]}`;
const serializePayload = payload => JSON.stringify(payload ?? []);
const pendingMarkerKey = key => `ALZINO_ERP_SYNC_PENDING_${KEY_TO_DOMAIN[key]}`;
const setPendingMarker = (key, baseVersion) => {
  try {
    localStorage.setItem(pendingMarkerKey(key), JSON.stringify({
      baseVersion: baseVersion != null && Number.isFinite(Number(baseVersion)) ? Number(baseVersion) : null,
      queuedAt: new Date().toISOString()
    }));
  } catch {}
};
const clearPendingMarker = key => {
  try { localStorage.removeItem(pendingMarkerKey(key)); } catch {}
};
const emitCloudSyncStatus = (key, status, message = '') => {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('alzino-cloud-sync-status', {
    detail: { key, status, message, at: new Date().toISOString() }
  }));
};
// A default UPI QR is already stored on its account record. Older settings
// duplicated the same (potentially large) base64 image at the shop-config
// root as well. Keep compatibility for legacy configs without that account,
// but canonicalize synced configs to a single copy.
const compactCloudPayload = (key, payload) => {
  if (key !== 'SHOP_CONFIG' || !payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  const defaultAccount = (payload.upiAccounts || []).find(account => account?.isDefault) || payload.upiAccounts?.[0];
  if (!defaultAccount?.qrCodeImage || payload.qrCodeImage !== defaultAccount.qrCodeImage) return payload;
  return { ...payload, qrCodeImage: null };
};
const preserveBeforeCloudOverwrite = async (key, localPayload, cloudPayload) => {
  const result = await prepareCloudOverwriteWithFallback({
    key,
    localPayload: compactCloudPayload(key, localPayload),
    cloudPayload: compactCloudPayload(key, cloudPayload)
  });
  if (!result.canOverwrite) {
    emitCloudSyncStatus(key, 'paused', 'Cloud sync is retrying automatically after securing a recovery copy. Your local data is kept.');
    if (typeof window !== 'undefined' && !recoveryRetryTimer) {
      recoveryRetryTimer = setTimeout(() => {
        recoveryRetryTimer = null;
        window.dispatchEvent(new Event('alzino-cloud-hydration-retry'));
      }, 30_000);
    }
    return false;
  }
  if (result.recoveryDraft && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('alzino-cloud-recovery-copy-saved', { detail: result.recoveryDraft }));
  }
  return true;
};
const knownDomainsStorageKey = orgId => `ALZINO_ERP_CLOUD_DOMAINS_${orgId}`;

const cacheGoodInventorySnapshot = (orgId, inventory) => {
  if (!Array.isArray(inventory) || countValidInventoryProducts(inventory) === 0) return;
  if (!saveLastGoodInventorySnapshot(inventory, localStorage, orgId)) return;
  void saveToSsdIndexedDb(inventoryLastGoodKey(orgId), inventory);
};

const restoreLastGoodInventoryOnClient = async (orgId = getAuthenticatorIdentity()?.organizationId) => {
  let inventory = readLastGoodInventorySnapshot(localStorage, orgId);
  if (countValidInventoryProducts(inventory) === 0) {
    inventory = await loadFromSsdIndexedDb(inventoryLastGoodKey(orgId));
  }
  if (countValidInventoryProducts(inventory) === 0) return false;
  try { localStorage.setItem('ALZINO_ERP_INVENTORY', JSON.stringify(inventory)); } catch {}
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('alzino-cloud-inventory-preserved', { detail: { inventory } }));
  }
  return true;
};

const getKnownCloudDomains = orgId => {
  try {
    const parsed = JSON.parse(localStorage.getItem(knownDomainsStorageKey(orgId)) || '[]');
    return new Set(Array.isArray(parsed) ? parsed : []);
  } catch {
    return new Set();
  }
};

const rememberCloudDomain = (orgId, key) => {
  try {
    const known = getKnownCloudDomains(orgId);
    known.add(key);
    localStorage.setItem(knownDomainsStorageKey(orgId), JSON.stringify([...known]));
  } catch {}
};

let publicCatalogTimer = null;
let publicCatalogRevision = 0;
// Keep a per-session catalog snapshot so an inventory edit does not download
// every public product row again just to compute the next incremental upsert.
const publishedCatalogSnapshots = new Map();

const fetchPublishedCatalogSnapshot = async (client, organizationId) => {
  const fullColumns = 'id, name, brand, category, sell_price, mrp, stock_status, image_url, offer_text, is_published, specifications, description';
  const legacyColumns = 'id, name, brand, category, sell_price, mrp, stock_status, image_url, offer_text, is_published';
  const fetchAllRows = async columns => {
    const rows = [];
    const pageSize = 500;
    for (let from = 0; ; from += pageSize) {
      const { data, error } = await client.from('catalog_products')
        .select(columns)
        .eq('organization_id', organizationId)
        .order('id')
        .range(from, from + pageSize - 1);
      if (error) return { rows: null, error };
      rows.push(...(data || []));
      if (!data || data.length < pageSize) return { rows, error: null };
    }
  };

  let result = await fetchAllRows(fullColumns);
  let supportsProductDetails = true;
  if (result.error && /specifications|description|column/i.test(result.error.message || '')) {
    supportsProductDetails = false;
    result = await fetchAllRows(legacyColumns);
  }
  if (result.error) throw result.error;
  return { rows: result.rows, supportsProductDetails };
};

export const getActiveOrgId = async (client = getSupabaseClient()) => {
  if (!client) return null;
  const identity = getAuthenticatorIdentity();
  if (!identity) return null;

  const { data: profile, error } = await client
    .from('profiles')
    .select('organization_id, is_active')
    .eq('id', identity.id)
    .maybeSingle();

  if (error || !profile?.is_active || !profile.organization_id || profile.organization_id !== identity.organizationId) return null;
  return profile.organization_id;
};

// Remove only rows that were included in a verified local archive. A domain is
// updated only if its cloud version still matches the archived snapshot.
export const purgeArchivedCloudRecords = async (archiveOrganizationId, archiveCutoff, archiveDomains, purgePlan) => {
  const client = getSupabaseClient();
  if (!client || !isSupabaseConfigured()) return { success: false, reason: 'Supabase is not configured.' };
  const orgId = await getActiveOrgId(client);
  if (!orgId) return { success: false, reason: 'Sign in with an authorized shop account to archive cloud data.' };
  const identity = getAuthenticatorIdentity();
  const { data: profile, error: profileError } = await client.from('profiles').select('role, is_active').eq('id', identity?.id).maybeSingle();
  if (profileError || !profile?.is_active || profile.role !== 'admin' || identity?.portal !== 'admin') return { success: false, reason: 'Only an active admin account can permanently remove archived records.' };
  if (String(archiveOrganizationId) !== String(orgId)) return { success: false, reason: 'This archive belongs to a different shop and cannot be used to delete this shop’s data.' };

  const domainNames = Object.keys(purgePlan || {});
  const allowedDomains = new Set(['invoices', 'expenses', 'repairJobs', 'usedPurchases', 'warrantyClaims']);
  if (domainNames.some(domain => !allowedDomains.has(domain))) return { success: false, reason: 'Archive cleanup includes a protected record type.' };
  const expected = archiveDomains || {};
  const currentRows = {};
  for (const domain of domainNames) {
    const key = DOMAIN_TO_KEY[domain];
    const archivedRow = expected[domain];
    if (!key || !archivedRow || !Array.isArray(archivedRow.payload)) {
      return { success: false, reason: `Archive is missing a valid ${domain} snapshot.` };
    }
    const { data, error } = await client.from(STORE_STATE_TABLE)
      .select('payload, version')
      .eq('organization_id', orgId)
      .eq('domain', domain)
      .maybeSingle();
    if (error) return { success: false, reason: error.message };
    if (!data || Number(data.version || 0) !== Number(archivedRow.version || 0) ||
        serializePayload(data.payload) !== serializePayload(archivedRow.payload)) {
      return { success: false, reason: `${domain} changed after this archive was made. Create a fresh archive before deleting cloud records.` };
    }
    const requestedIds = new Set((purgePlan[domain] || []).map(String));
    const validIds = new Set(data.payload.filter(record => {
      const rawDate = record?.date || record?.createdAt || record?.created_at || record?.invoiceDate || record?.purchaseDate;
      const timestamp = rawDate ? Date.parse(rawDate) : NaN;
      const id = record?.id ?? record?.invoiceNo ?? record?.jobId ?? record?.voucherNo ?? record?.claimId;
      const status = String(record?.paymentStatus || '').toLowerCase();
      const settled = !status.includes('due') && !status.includes('unpaid') && !status.includes('pending') && Number(record?.balanceDue || record?.balance || 0) <= 0 && Number(record?.khataDue || 0) <= 0;
      let domainEligible = domain === 'expenses' || domain === 'usedPurchases';
      if (domain === 'invoices') domainEligible = settled;
      if (domain === 'repairJobs') domainEligible = record?.status === 'Delivered' && Number(record?.balanceDue || 0) <= 0;
      if (domain === 'warrantyClaims') domainEligible = ['closed', 'resolved', 'completed'].includes(String(record?.status || '').toLowerCase());
      return id != null && Number.isFinite(timestamp) && timestamp < new Date(`${archiveCutoff}T00:00:00`).getTime() && domainEligible;
    }).map(record => String(record?.id ?? record?.invoiceNo ?? record?.jobId ?? record?.voucherNo ?? record?.claimId)));
    if ([...requestedIds].some(id => !validIds.has(id))) return { success: false, reason: `The ${domain} cleanup list contains records outside the selected date or closure rules.` };
    currentRows[domain] = { key, row: data };
  }

  const updatedDomains = {};
  for (const domain of domainNames) {
    const { key, row } = currentRows[domain];
    const ids = new Set((purgePlan[domain] || []).map(String));
    const nextPayload = row.payload.filter(record => !ids.has(String(record?.id ?? record?.invoiceNo ?? record?.jobId ?? record?.voucherNo ?? record?.claimId ?? '')));
    if (nextPayload.length === row.payload.length) {
      updatedDomains[domain] = nextPayload;
      continue;
    }
    const { data, error } = await client.from(STORE_STATE_TABLE)
      .update({ payload: nextPayload, updated_at: new Date().toISOString() })
      .eq('organization_id', orgId)
      .eq('domain', domain)
      .eq('version', row.version)
      .select('version')
      .maybeSingle();
    if (error || !data) return { success: false, reason: error?.message || `${domain} changed during deletion. Some earlier archive domains may already be cleared; keep this SSD archive safe.` };
    const scope = scopeKey(orgId, key);
    versionByScope.set(scope, Number(data.version || Number(row.version) + 1));
    lastCloudPayloads.set(scope, serializePayload(nextPayload));
    pendingCloudWrites.delete(key);
    if (debounceTimers[key]) clearTimeout(debounceTimers[key]);
    updatedDomains[domain] = nextPayload;
  }
  return { success: true, updatedDomains };
};

export const syncPublishedCatalog = (inventory = []) => {
  if (!isSupabaseConfigured()) return;
  const snapshot = Array.isArray(inventory) ? inventory : [];
  const validInventoryItems = snapshot.filter(item => item?.id && item?.name);
  // Inventory can be temporarily empty while a device restores its cloud or
  // recovery copy. Never let that transient state erase the public catalog.
  // A full catalog can also arrive partially hydrated, so reject catastrophic
  // shrinkage until a complete inventory snapshot is available.
  if (validInventoryItems.length === 0) {
    console.warn('[PublicCatalog] Skipped catalog sync because inventory is empty or unavailable.');
    return;
  }
  if (publicCatalogTimer) clearTimeout(publicCatalogTimer);
  // Inventory updates are immutable in the app; keep the existing array
  // reference instead of cloning every product and its nested IMEI/image data.
  const revision = ++publicCatalogRevision;
  publicCatalogTimer = setTimeout(async () => {
    try {
      const client = getSupabaseClient();
      const organizationId = await getActiveOrgId(client);
      if (!organizationId || revision !== publicCatalogRevision) return;
      const catalogImageUrls = await getPublishedProductImageUrls(organizationId, snapshot);
      if (revision !== publicCatalogRevision) return;

      const products = snapshot.filter(item => item?.id && item?.name).map(item => {
        const stock = Math.max(0, Number(item.stock) || 0);
        const sellPrice = getProductSellingPrice(item);
        const imageCandidates = [item.imageUrl, item.publicImageUrl, item.image];
        const publicImage = catalogImageUrls.get(String(item.id)) || imageCandidates
          .find(image => typeof image === 'string' && /^https?:\/\//i.test(image) && !/\/storage\/v1\/object\/sign\//i.test(image)) ||
          imageCandidates.map(getPublicProductImageUrlFromSignedUrl).find(Boolean) ||
          null;
        const publicSpecifications = sanitizePublicSpecifications(item.specifications);
        const specifications = { ...(publicSpecifications && typeof publicSpecifications === 'object' && !Array.isArray(publicSpecifications) ? publicSpecifications : {}) };
        ['ram', 'storage', 'capacity', 'color'].forEach(key => {
          const value = item[key];
          if (value != null && String(value).trim()) specifications[key] = String(value).trim();
        });
        return {
          organization_id: organizationId,
          id: String(item.id),
          name: String(item.name).trim(),
          brand: item.brand || null,
          category: item.category || null,
          sell_price: sellPrice,
          // `catalog_products` requires MRP to be at least the selling price.
          // Inventory imports often use 0 for an unknown MRP, so publish that
          // as NULL instead of rejecting the entire catalog sync.
          mrp: Number(item.mrp) >= sellPrice && Number(item.mrp) > 0 ? Number(item.mrp) : null,
          stock_status: stock > 0 ? 'Available in store' : 'Out of stock',
          image_url: publicImage,
          specifications,
          description: String(item.description || '').trim() || null,
          offer_text: item.offer?.label || item.offerText || null,
          is_published: isProductEligibleForStorefront(item),
          updated_at: new Date().toISOString()
        };
      });

      let catalogSnapshot = publishedCatalogSnapshots.get(organizationId);
      if (!catalogSnapshot) {
        catalogSnapshot = await fetchPublishedCatalogSnapshot(client, organizationId);
        if (revision !== publicCatalogRevision) return;
        catalogSnapshot.products = new Map(catalogSnapshot.rows.map(item => [String(item.id), item]));
        delete catalogSnapshot.rows;
        publishedCatalogSnapshots.set(organizationId, catalogSnapshot);
      }
      const { products: existingById, supportsProductDetails } = catalogSnapshot;
      if (existingById.size >= 20 && products.length < existingById.size * 0.5) {
        console.warn(`[PublicCatalog] Skipped catalog sync because the inventory snapshot unexpectedly dropped from ${existingById.size} products to ${products.length}.`);
        return;
      }
      const changedProducts = products.filter(product => {
        const current = existingById.get(String(product.id));
        if (!current) return true;
        return current.name !== product.name ||
          current.brand !== product.brand ||
          current.category !== product.category ||
          Number(current.sell_price) !== product.sell_price ||
          (current.mrp == null ? null : Number(current.mrp)) !== product.mrp ||
          current.stock_status !== product.stock_status ||
          current.image_url !== product.image_url ||
          current.offer_text !== product.offer_text ||
          (supportsProductDetails && (JSON.stringify(current.specifications || {}) !== JSON.stringify(product.specifications) ||
          (current.description || null) !== product.description)) ||
          current.is_published !== product.is_published;
      });
      if (changedProducts.length) {
        const rowsToUpsert = supportsProductDetails ? changedProducts : changedProducts.map(({ specifications, description, ...product }) => product);
        const { error } = await client.from('catalog_products').upsert(rowsToUpsert, {
          onConflict: 'organization_id,id'
        });
        if (error) throw error;
      }

      const currentIds = new Set(products.map(item => item.id));
      const removedIds = [...existingById.keys()].filter(id => !currentIds.has(id));
      for (let offset = 0; offset < removedIds.length; offset += 500) {
        if (revision !== publicCatalogRevision) return;
        const { error } = await client.from('catalog_products')
          .delete()
          .eq('organization_id', organizationId)
          .in('id', removedIds.slice(offset, offset + 500));
        if (error) throw error;
      }
      if (revision !== publicCatalogRevision) return;
      catalogSnapshot.products = new Map(products.map(product => [String(product.id), product]));
    } catch (error) {
      console.warn('[PublicCatalog] Could not sync storefront products:', error.message);
    }
  }, 500);
};

const authRequired = () => ({ success: false, reason: 'Sign in with an authorized shop account to sync data.' });

// Empty or sharply truncated cloud snapshots can arrive during a failed
// hydration. Keep the best saved copy and let the normal sync effect restore it.
const keepLocalInventoryWhenCloudIsEmpty = async (orgId, cloudPayload, cloudVersion, localPayload, setter) => {
  if (!Array.isArray(cloudPayload)) return null;
  let savedInventory = Array.isArray(localPayload) ? localPayload : [];
  const lastGoodInventory = readLastGoodInventorySnapshot(localStorage, orgId);
  if (countValidInventoryProducts(lastGoodInventory) > countValidInventoryProducts(savedInventory)) {
    savedInventory = lastGoodInventory;
  }
  if (countValidInventoryProducts(savedInventory) === 0 && orgId) {
    const recovery = await loadFromSsdIndexedDb(`ALZINO_ERP_ORG_RECOVERY_${String(orgId)}`);
    if (String(recovery?.organizationId) === String(orgId) && Array.isArray(recovery?.domains?.INVENTORY) && recovery.domains.INVENTORY.length > 0) {
      savedInventory = recovery.domains.INVENTORY;
    }
  }
  if (!shouldPreserveInventorySnapshot(savedInventory, cloudPayload)) return null;
  if (countValidInventoryProducts(savedInventory) === 0) return null;
  cacheGoodInventorySnapshot(orgId, savedInventory);
  const scope = scopeKey(orgId, 'INVENTORY');
  versionByScope.set(scope, Number(cloudVersion || 0));
  lastCloudPayloads.set(scope, serializePayload(cloudPayload));
  rememberCloudDomain(orgId, 'INVENTORY');
  setter?.(savedInventory);
  try { localStorage.setItem('ALZINO_ERP_INVENTORY', JSON.stringify(savedInventory)); } catch {}
  console.warn(`[CloudSync] Restored ${countValidInventoryProducts(savedInventory)} saved products because the incoming cloud inventory was empty or incomplete.`);
  return savedInventory;
};

const applyCloudSnapshotOrRestorePending = async (orgId, key, cloudPayload, cloudVersion, setter) => {
  let marker;
  let localPayload;
  try {
    marker = JSON.parse(localStorage.getItem(pendingMarkerKey(key)) || 'null');
    localPayload = JSON.parse(localStorage.getItem(`ALZINO_ERP_${key}`) || 'null');
  } catch {
    clearPendingMarker(key);
  }
  if (key === 'INVENTORY') {
    const preservedInventory = await keepLocalInventoryWhenCloudIsEmpty(orgId, cloudPayload, cloudVersion, localPayload, setter);
    if (preservedInventory) return preservedInventory;
  }
  if (!marker || localPayload == null) {
    if (!marker && localPayload != null && !await preserveBeforeCloudOverwrite(key, localPayload, cloudPayload)) {
      if (key === 'INVENTORY') cacheGoodInventorySnapshot(orgId, localPayload);
      return localPayload;
    }
    clearPendingMarker(key);
    setter?.(cloudPayload);
    if (key === 'INVENTORY') cacheGoodInventorySnapshot(orgId, cloudPayload);
    return cloudPayload;
  }

  const pendingData = compactCloudPayload(key, localPayload);
  const serializedPending = serializePayload(pendingData);
  const resolution = resolveCloudSnapshot({ marker, localPayload: pendingData, cloudPayload, cloudVersion });
  if (resolution.action === 'use-cloud') {
    if (!await preserveBeforeCloudOverwrite(key, pendingData, cloudPayload)) {
      setter?.(localPayload);
      return localPayload;
    }
    clearPendingMarker(key);
    setter?.(cloudPayload);
    if (key === 'INVENTORY') cacheGoodInventorySnapshot(orgId, cloudPayload);
    return cloudPayload;
  }

  if (resolution.action === 'restore-local') {
    pendingCloudWrites.set(key, {
      serialized: serializedPending,
      data: pendingData,
      baseVersion: Number(cloudVersion),
      attempts: 0
    });
    setPendingMarker(key, cloudVersion);
    emitCloudSyncStatus(key, 'error', `Recovered an unsynced ${key} update. Retrying automatically.`);
    setter?.(localPayload);
    if (key === 'INVENTORY') cacheGoodInventorySnapshot(orgId, localPayload);
    return localPayload;
  }

  const conflictKey = `ALZINO_ERP_SYNC_CONFLICT_${KEY_TO_DOMAIN[key]}`;
  try { localStorage.setItem(conflictKey, JSON.stringify({ payload: pendingData, savedAt: new Date().toISOString() })); } catch {}
  clearPendingMarker(key);
  conflictedDomains.add(key);
  versionByScope.set(scopeKey(orgId, key), Number(cloudVersion || 0));
  lastCloudPayloads.set(scopeKey(orgId, key), serializePayload(cloudPayload));
  // Conflict resolution is handled automatically by the app. Keep this out of
  // the client-facing sync warning UI; the local payload is archived first.
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('alzino-cloud-sync-conflict', {
      detail: { key, localPayload: pendingData, cloudPayload, conflictKey }
    }));
  }
  return cloudPayload;
};

export const pushCollectionToCloud = (key, data) => {
  if (!isSupabaseConfigured() || !KEY_TO_DOMAIN[key]) return;
  if (conflictedDomains.has(key)) return;
  if (debounceTimers[key]) clearTimeout(debounceTimers[key]);
  const cloudData = compactCloudPayload(key, data);
  // A brief empty inventory state can happen while the app is hydrating. Never
  // queue it as a full replacement for the saved inventory domain.
  if (key === 'INVENTORY' && (!Array.isArray(cloudData) || cloudData.length === 0)) {
    console.warn('[CloudSync] Skipped an empty inventory write.');
    void restoreLastGoodInventoryOnClient();
    return;
  }
  const serialized = serializePayload(cloudData);
  const domain = KEY_TO_DOMAIN[key];
  const knownScope = [...versionByScope.keys()].find(scope => scope.endsWith(`:${domain}`));
  if (knownScope && lastCloudPayloads.get(knownScope) === serialized) {
    pendingCloudWrites.delete(key);
    return;
  }
  const previousPending = pendingCloudWrites.get(key);
  const pending = {
    serialized,
    data: cloudData,
    baseVersion: previousPending?.baseVersion ?? (knownScope ? versionByScope.get(knownScope) : undefined),
    attempts: previousPending?.attempts || 0
  };
  pendingCloudWrites.set(key, pending);
  setPendingMarker(key, pending.baseVersion);
  emitCloudSyncStatus(key, 'queued', 'Saving changes to the cloud…');
  if (retryTimers[key]) clearTimeout(retryTimers[key]);

  debounceTimers[key] = setTimeout(async () => {
    const currentPending = pendingCloudWrites.get(key);
    if (!currentPending || currentPending.serialized !== serialized) return;
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        emitCloudSyncStatus(key, 'paused', getCloudSyncMessage(null, { online: false }));
        return;
      }
      const client = getSupabaseClient();
      const orgId = await getActiveOrgId(client);
      if (!orgId) {
        emitCloudSyncStatus(key, 'paused', 'Waiting for authorized cloud access. Your changes are saved on this device.');
        return;
      }
      const scope = scopeKey(orgId, key);
      let expectedVersion = currentPending.baseVersion ?? versionByScope.get(scope);
      if (key === 'INVENTORY') {
        let previousInventory = lastCloudPayloads.get(scope);
        // Read the current cloud snapshot when this device has not hydrated
        // inventory yet. This protects the first write from replacing a full
        // stock list with a partially loaded one.
        if (previousInventory === undefined || expectedVersion === undefined) {
          const { data: current, error: readError } = await client
            .from(STORE_STATE_TABLE)
            .select('payload, version')
            .eq('organization_id', orgId)
            .eq('domain', KEY_TO_DOMAIN[key])
            .maybeSingle();
          if (readError) throw readError;
          if (current) {
            previousInventory = current.payload;
            expectedVersion = Number(current.version || 1);
            versionByScope.set(scope, expectedVersion);
            lastCloudPayloads.set(scope, serializePayload(current.payload));
          } else {
            previousInventory = [];
            expectedVersion = 0;
            versionByScope.set(scope, 0);
          }
        } else {
          try { previousInventory = JSON.parse(previousInventory); } catch { previousInventory = []; }
        }
        const previousCount = Array.isArray(previousInventory) ? previousInventory.filter(item => item?.id && item?.name).length : 0;
        const nextCount = cloudData.filter(item => item?.id && item?.name).length;
        if (previousCount >= 20 && nextCount < previousCount * 0.5) {
          console.warn(`[CloudSync] Skipped an incomplete inventory write (${nextCount} of ${previousCount} saved products).`);
          pendingCloudWrites.delete(key);
          clearPendingMarker(key);
          void restoreLastGoodInventoryOnClient(orgId);
          return;
        }
        cacheGoodInventorySnapshot(orgId, cloudData);
      }
      // Realtime pulls update React state too. Skip writing the same snapshot
      // back to Supabase so one update doesn't create an echo loop.
      if (lastCloudPayloads.get(scope) === serialized) {
        pendingCloudWrites.delete(key);
        clearPendingMarker(key);
        emitCloudSyncStatus(key, 'saved');
        return;
      }
      const identity = getAuthenticatorIdentity();
      if (expectedVersion === undefined) {
        const { data: current, error: readError } = await client
          .from(STORE_STATE_TABLE)
          .select('payload, version')
          .eq('organization_id', orgId)
          .eq('domain', KEY_TO_DOMAIN[key])
          .maybeSingle();
        if (readError) throw readError;
        if (current) {
          expectedVersion = Number(current.version || 1);
          versionByScope.set(scope, expectedVersion);
          lastCloudPayloads.set(scope, serializePayload(current.payload));
          if (lastCloudPayloads.get(scope) === serialized) {
            pendingCloudWrites.delete(key);
            clearPendingMarker(key);
            emitCloudSyncStatus(key, 'saved');
            return;
          }
        } else {
          expectedVersion = 0;
          versionByScope.set(scope, 0);
        }
      }
      const latestPending = pendingCloudWrites.get(key);
      if (latestPending?.serialized === serialized && latestPending.baseVersion == null) {
        latestPending.baseVersion = expectedVersion;
        setPendingMarker(key, expectedVersion);
      }

      let savedVersion;
      let error;
      if (expectedVersion === 0) {
        const result = await client.from(STORE_STATE_TABLE).insert({
          organization_id: orgId,
          domain: KEY_TO_DOMAIN[key],
          payload: cloudData ?? [],
          updated_at: new Date().toISOString(),
          updated_by: identity?.id ?? null
        }).select('version').maybeSingle();
        error = result.error;
        savedVersion = result.data?.version;
      } else {
        const result = await client.from(STORE_STATE_TABLE).update({
          payload: cloudData ?? [],
          updated_at: new Date().toISOString(),
          updated_by: identity?.id ?? null
        })
          .eq('organization_id', orgId)
          .eq('domain', KEY_TO_DOMAIN[key])
          .eq('version', expectedVersion)
          .select('version')
          .maybeSingle();
        error = result.error;
        savedVersion = result.data?.version;
      }

      if (error) {
        // Concurrent first inserts are resolved the same way as stale updates.
        if (error.code !== '23505') throw error;
      }
      if (!savedVersion) {
        const { data: latest, error: latestError } = await client
          .from(STORE_STATE_TABLE)
          .select('payload, version')
          .eq('organization_id', orgId)
          .eq('domain', KEY_TO_DOMAIN[key])
          .maybeSingle();
        if (latestError) throw latestError;
        const latestPayload = latest?.payload ?? [];
        const latestVersion = Number(latest?.version || 0);
        const latestLocal = pendingCloudWrites.get(key)?.data ?? cloudData ?? [];
        const conflictKey = `ALZINO_ERP_SYNC_CONFLICT_${KEY_TO_DOMAIN[key]}`;
        try { localStorage.setItem(conflictKey, JSON.stringify({ payload: latestLocal, savedAt: new Date().toISOString() })); } catch {}
        versionByScope.set(scope, latestVersion);
        lastCloudPayloads.set(scope, serializePayload(latestPayload));
        conflictedDomains.add(key);
        pendingCloudWrites.delete(key);
        clearPendingMarker(key);
        // The app silently merges distinct records and keeps a local recovery
        // copy for same-record edits, so don't surface a blocking conflict alert.
        window.dispatchEvent(new CustomEvent('alzino-cloud-sync-conflict', {
          detail: { key, localPayload: latestLocal, cloudPayload: latestPayload, conflictKey }
        }));
        return;
      }
      versionByScope.set(scope, Number(savedVersion));
      lastCloudPayloads.set(scope, serialized);
      const newerPending = pendingCloudWrites.get(key);
      if (newerPending?.serialized === serialized) {
        pendingCloudWrites.delete(key);
        clearPendingMarker(key);
      }
      else if (newerPending) {
        newerPending.baseVersion = Number(savedVersion);
        setPendingMarker(key, savedVersion);
      }
      try { localStorage.removeItem(`ALZINO_ERP_SYNC_CONFLICT_${KEY_TO_DOMAIN[key]}`); } catch {}
      emitCloudSyncStatus(key, 'saved');
    } catch (err) {
      console.warn(`[CloudSync] Could not save ${key}:`, err);
      const failedPending = pendingCloudWrites.get(key);
      if (failedPending?.serialized === serialized) {
        failedPending.attempts = (failedPending.attempts || 0) + 1;
        setPendingMarker(key, failedPending.baseVersion);
        emitCloudSyncStatus(key, 'error', `${getCloudSyncMessage(err, { online: typeof navigator === 'undefined' || navigator.onLine !== false })} Retrying automatically.`);
        const delay = Math.min(60_000, 1_000 * (2 ** Math.min(failedPending.attempts - 1, 6)));
        if (retryTimers[key]) clearTimeout(retryTimers[key]);
        retryTimers[key] = setTimeout(() => {
          retryTimers[key] = null;
          const stillPending = pendingCloudWrites.get(key);
          if (stillPending?.serialized === serialized) pushCollectionToCloud(key, stillPending.data);
        }, delay);
      }
    }
  }, 500);
};

export const retryPendingCloudWrites = () => {
  pendingCloudWrites.forEach((pending, key) => {
    if (retryTimers[key]) clearTimeout(retryTimers[key]);
    retryTimers[key] = null;
    pushCollectionToCloud(key, pending.data);
  });
};

// Resume queued local changes as soon as connectivity returns or an admin
// returns to a tab that was paused while offline.
if (typeof window !== 'undefined') {
  window.addEventListener('online', retryPendingCloudWrites);
  window.addEventListener('focus', retryPendingCloudWrites);
}

export const resolveCloudConflict = (key) => conflictedDomains.delete(key);

export const pullAllFromCloud = async (setters = {}) => {
  if (!isSupabaseConfigured()) return { success: false, reason: 'Supabase is not configured.' };
  const client = getSupabaseClient();
  if (!client) return { success: false, reason: 'Supabase client is unavailable.' };
  const orgId = await getActiveOrgId(client);
  if (!orgId) return authRequired();

  const { data, error } = await client
    .from(STORE_STATE_TABLE)
    .select('domain, payload, updated_at, version')
    .eq('organization_id', orgId);

  if (error) return { success: false, error: error.message };
  let count = 0;
  const foundDomains = new Set();
  for (const row of (data || [])) {
    const key = DOMAIN_TO_KEY[row.domain];
    if (!key || !setters[key] || row.payload === undefined) continue;
    foundDomains.add(key);
    rememberCloudDomain(orgId, key);
    const scope = scopeKey(orgId, key);
    lastCloudPayloads.set(scope, serializePayload(row.payload));
    versionByScope.set(scope, Number(row.version || 1));
    const recoveredPayload = await applyCloudSnapshotOrRestorePending(orgId, key, row.payload, Number(row.version || 1), setters[key]);
    try { localStorage.setItem(`ALZINO_ERP_${key}`, JSON.stringify(recoveredPayload)); } catch {}
    count++;
  }
  for (const key of SYNC_KEYS) {
    if (foundDomains.has(key)) continue;
    versionByScope.set(scopeKey(orgId, key), 0);
    lastCloudPayloads.delete(scopeKey(orgId, key));
    // An absent row means "empty" only on devices that previously received
    // that domain from this shop. Preserve first-device local data so it can
    // still be deliberately seeded to a new, empty shop cloud.
    let hasPendingMarker = false;
    try { hasPendingMarker = Boolean(localStorage.getItem(pendingMarkerKey(key))); } catch {}
    if (getKnownCloudDomains(orgId).has(key) || hasPendingMarker) {
      pendingCloudWrites.delete(key);
      if (debounceTimers[key]) clearTimeout(debounceTimers[key]);
      conflictedDomains.delete(key);
      const recoveredPayload = await applyCloudSnapshotOrRestorePending(orgId, key, [], 0, setters[key]);
      try { localStorage.setItem(`ALZINO_ERP_${key}`, JSON.stringify(recoveredPayload)); } catch {}
      if (!conflictedDomains.has(key)) try { localStorage.removeItem(`ALZINO_ERP_SYNC_CONFLICT_${KEY_TO_DOMAIN[key]}`); } catch {}
    }
  }
  // pullAllFromCloud can restore locally persisted unsynced writes into the
  // in-memory queue. Resume those immediately: the auth-ready event may have
  // fired before this queue was reconstructed after a page reload.
  retryPendingCloudWrites();
  return { success: true, count, source: STORE_STATE_TABLE };
};

export const pullCollectionFromCloud = async (key, setter) => {
  if (!isSupabaseConfigured() || !KEY_TO_DOMAIN[key]) return { success: false, reason: 'Supabase is not configured.' };
  const client = getSupabaseClient();
  const orgId = await getActiveOrgId(client);
  if (!orgId) return authRequired();
  const { data: row, error } = await client
    .from(STORE_STATE_TABLE)
    .select('payload, version')
    .eq('organization_id', orgId)
    .eq('domain', KEY_TO_DOMAIN[key])
    .maybeSingle();
  if (error) return { success: false, error: error.message };
  const scope = scopeKey(orgId, key);
  let payload = row?.payload ?? [];
  if (row) {
    versionByScope.set(scope, Number(row.version || 1));
    lastCloudPayloads.set(scope, serializePayload(payload));
    rememberCloudDomain(orgId, key);
  } else {
    versionByScope.set(scope, 0);
    lastCloudPayloads.set(scope, serializePayload([]));
  }
  let hasPendingMarker = false;
  try { hasPendingMarker = Boolean(localStorage.getItem(pendingMarkerKey(key))); } catch {}
  const shouldApplySnapshot = Boolean(row) || getKnownCloudDomains(orgId).has(key) || hasPendingMarker;
  if (shouldApplySnapshot) {
    if (!row) {
      pendingCloudWrites.delete(key);
      if (debounceTimers[key]) clearTimeout(debounceTimers[key]);
      conflictedDomains.delete(key);
    }
    payload = await applyCloudSnapshotOrRestorePending(orgId, key, payload, Number(row?.version || 0), setter);
    try { localStorage.setItem(`ALZINO_ERP_${key}`, JSON.stringify(payload)); } catch {}
    if (!conflictedDomains.has(key)) {
      try { localStorage.removeItem(`ALZINO_ERP_SYNC_CONFLICT_${KEY_TO_DOMAIN[key]}`); } catch {}
    }
    if (pendingCloudWrites.has(key)) retryPendingCloudWrites();
  }
  return { success: true, count: row ? 1 : 0, payload };
};

export const pushAllToCloud = async (stateObj = {}) => {
  if (!isSupabaseConfigured()) return { success: false, reason: 'Supabase is not configured.' };
  const client = getSupabaseClient();
  const orgId = await getActiveOrgId(client);
  if (!orgId) return authRequired();

  const { data: currentRows, error: readError } = await client
    .from(STORE_STATE_TABLE)
    .select('domain, payload, version')
    .eq('organization_id', orgId);
  if (readError) return { success: false, error: readError.message };
  const hasExistingBusinessData = currentRows?.some(row => {
    if (row.domain === 'shopConfig') return false;
    if (Array.isArray(row.payload)) return row.payload.length > 0;
    return row.payload && typeof row.payload === 'object' && Object.keys(row.payload).length > 0;
  });
  if (hasExistingBusinessData) {
    return { success: false, reason: 'The shop cloud already has data. Pull it to this device before syncing more changes.' };
  }
  const identity = getAuthenticatorIdentity();

  const rows = Object.entries(KEY_TO_DOMAIN)
    .filter(([key]) => stateObj[key] !== undefined)
    .map(([key, domain]) => ({
      organization_id: orgId,
      domain,
      payload: compactCloudPayload(key, stateObj[key]) ?? [],
      updated_at: new Date().toISOString(),
      updated_by: identity?.id ?? null
    }));

  if (!rows.length) return { success: true, count: 0, target: STORE_STATE_TABLE };
  // A first-device upload is only allowed when the cloud has no business
  // records. Use ignoreDuplicates so a row inserted by another device after
  // the preflight read can never be overwritten by this older local snapshot.
  const { error } = await client.from(STORE_STATE_TABLE).upsert(rows, {
    onConflict: 'organization_id,domain',
    ignoreDuplicates: true
  });
  if (error) return { success: false, error: error.message };
  const { data: savedRows, error: savedRowsError } = await client
    .from(STORE_STATE_TABLE)
    .select('domain, payload, version')
    .eq('organization_id', orgId);
  if (savedRowsError) return { success: false, error: savedRowsError.message };
  rows.forEach(row => {
    const key = DOMAIN_TO_KEY[row.domain];
    if (key) {
      const scope = scopeKey(orgId, key);
      const savedRow = savedRows?.find(current => current.domain === row.domain);
      versionByScope.set(scope, Number(savedRow?.version || 0));
      if (savedRow) lastCloudPayloads.set(scope, serializePayload(savedRow.payload));
    }
  });
  try {
    const { count: imagesCount } = await syncAllProductImagesToCloud(orgId);
    return { success: true, count: rows.length, imagesCount, target: STORE_STATE_TABLE };
  } catch (imageError) {
    return { success: false, error: `Shop data was uploaded, but product photos did not finish syncing: ${imageError.message}` };
  }
};

export const subscribeRealtimeSync = (setters = {}) => {
  if (!isSupabaseConfigured()) return () => {};
  const client = getSupabaseClient();
  if (!client) return () => {};
  let cancelled = false;
  let channel = null;
  let activeOrgId = null;
  let reconnectTimer = null;
  let reconnectAttempts = 0;
  let reconcileAfterReconnect = false;

  const reportReconnectFailure = error => {
    console.warn('[CloudSync] Realtime subscription error:', error);
    emitCloudSyncStatus('REALTIME', 'paused', 'Live updates are reconnecting. Your changes are saved on this device and will refresh automatically.');
    scheduleReconnect();
  };

  const scheduleReconnect = () => {
    if (cancelled || reconnectTimer) return;
    const delay = Math.min(30_000, 1_000 * (2 ** Math.min(reconnectAttempts, 5)));
    reconnectAttempts++;
    reconcileAfterReconnect = true;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      subscribeForCurrentUser().catch(reportReconnectFailure);
    }, delay);
  };

  const subscribeForCurrentUser = async () => {
    const orgId = await getActiveOrgId(client);
    if (cancelled) return;
    if (!orgId) {
      const previousChannel = channel;
      channel = null;
      activeOrgId = null;
      if (previousChannel) await client.removeChannel(previousChannel);
      emitCloudSyncStatus('REALTIME', 'saved');
      return;
    }
    if (orgId === activeOrgId) return;
    const previousChannel = channel;
    channel = null;
    activeOrgId = null;
    if (previousChannel) await client.removeChannel(previousChannel);
    activeOrgId = orgId;
    const nextChannel = client.channel(`store-state-${orgId}`)
      .on('postgres_changes', {
        event: '*', schema: 'public', table: STORE_STATE_TABLE,
        filter: `organization_id=eq.${orgId}`
      }, async payload => {
        const row = payload.eventType === 'DELETE' ? payload.old : payload.new;
        const key = row?.domain && DOMAIN_TO_KEY[row.domain];
        if (!key || !setters[key]) return;
        const scope = scopeKey(orgId, key);
        if (payload.eventType === 'DELETE') {
          let localPayload = null;
          try { localPayload = JSON.parse(localStorage.getItem(`ALZINO_ERP_${key}`) || 'null'); } catch {}
          if (key === 'INVENTORY' && await keepLocalInventoryWhenCloudIsEmpty(orgId, [], 0, localPayload, setters[key])) return;
          if (!await preserveBeforeCloudOverwrite(key, localPayload, [])) return;
          rememberCloudDomain(orgId, key);
          pendingCloudWrites.delete(key);
          clearPendingMarker(key);
          if (debounceTimers[key]) clearTimeout(debounceTimers[key]);
          conflictedDomains.delete(key);
          versionByScope.set(scope, 0);
          lastCloudPayloads.set(scope, serializePayload([]));
          setters[key]([]);
          try { localStorage.setItem(`ALZINO_ERP_${key}`, '[]'); } catch {}
          try { localStorage.removeItem(`ALZINO_ERP_SYNC_CONFLICT_${KEY_TO_DOMAIN[key]}`); } catch {}
          return;
        }
        if (row.payload === undefined) return;
        rememberCloudDomain(orgId, key);
        const serialized = serializePayload(row.payload);
        const incomingVersion = Number(row.version || 1);
        const knownVersion = versionByScope.get(scope) || 0;
        if (incomingVersion < knownVersion) return;
        versionByScope.set(scope, incomingVersion);
        const pending = pendingCloudWrites.get(key);
        if (pending) {
          if (pending.serialized !== serialized) lastCloudPayloads.set(scope, serialized);
          return;
        }
        if (conflictedDomains.has(key)) {
          lastCloudPayloads.set(scope, serialized);
          return;
        }
        if (lastCloudPayloads.get(scope) === serialized) {
          return;
        }
        if (key === 'INVENTORY') {
          let localPayload = null;
          try { localPayload = JSON.parse(localStorage.getItem(`ALZINO_ERP_${key}`) || 'null'); } catch {}
          if (await keepLocalInventoryWhenCloudIsEmpty(orgId, row.payload, incomingVersion, localPayload, setters[key])) return;
        }
        lastCloudPayloads.set(scope, serialized);
        setters[key](row.payload);
        try { localStorage.setItem(`ALZINO_ERP_${key}`, JSON.stringify(row.payload)); } catch {}
      });
    channel = nextChannel;
    nextChannel.subscribe((status, error) => {
      if (cancelled || channel !== nextChannel) return;
      if (status === 'SUBSCRIBED') {
        reconnectAttempts = 0;
        if (!reconcileAfterReconnect) {
          emitCloudSyncStatus('REALTIME', 'saved');
          return;
        }
        reconcileAfterReconnect = false;
        pullAllFromCloud(setters).then(result => {
          if (cancelled || channel !== nextChannel) return;
          if (result.success) emitCloudSyncStatus('REALTIME', 'saved');
          else emitCloudSyncStatus('REALTIME', 'paused', result.error
            ? getCloudSyncMessage(result.error, { online: typeof navigator === 'undefined' || navigator.onLine !== false, operation: 'load' })
            : result.reason || 'Live updates reconnected, but cloud records could not be refreshed.');
        }).catch(reportReconnectFailure);
        return;
      }
      if (!['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'].includes(status)) return;
      console.warn(`[CloudSync] Realtime channel ${status}:`, error || 'No error details provided.');
      reconcileAfterReconnect = true;
      emitCloudSyncStatus('REALTIME', 'paused', 'Live updates are reconnecting. Your changes are saved on this device and will refresh automatically.');
      if (status === 'CHANNEL_ERROR') {
        // Supabase retries channel errors; keep this channel current so its
        // subsequent SUBSCRIBED callback can reconcile cloud state.
        return;
      }
      // TIMEOUT and CLOSED channels will not complete the current subscription.
      channel = null;
      activeOrgId = null;
      scheduleReconnect();
    });
  };
  subscribeForCurrentUser().catch(reportReconnectFailure);
  const handleAuthReady = () => {
    retryPendingCloudWrites();
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    subscribeForCurrentUser().catch(reportReconnectFailure);
  };
  window.addEventListener('alzino-cloud-auth-ready', handleAuthReady);
  window.addEventListener('alzino-cloud-auth-changed', handleAuthReady);

  return () => {
    cancelled = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = null;
    window.removeEventListener('alzino-cloud-auth-ready', handleAuthReady);
    window.removeEventListener('alzino-cloud-auth-changed', handleAuthReady);
    const activeChannel = channel;
    channel = null;
    activeOrgId = null;
    if (activeChannel) client.removeChannel(activeChannel);
  };
};

export const wipeAllDataFromCloud = async () => {
  if (!isSupabaseConfigured()) return { success: false, reason: 'Supabase is not configured.' };
  const client = getSupabaseClient();
  const orgId = await getActiveOrgId(client);
  if (!orgId) return authRequired();
  if (publicCatalogTimer) clearTimeout(publicCatalogTimer);
  publicCatalogTimer = null;
  publicCatalogRevision++;
  for (const key of SYNC_KEYS) {
    if (debounceTimers[key]) clearTimeout(debounceTimers[key]);
    pendingCloudWrites.delete(key);
    clearPendingMarker(key);
    conflictedDomains.delete(key);
  }
  const { error: stateError } = await client.from(STORE_STATE_TABLE).delete().eq('organization_id', orgId);
  if (stateError) return { success: false, error: stateError.message };
  for (const key of SYNC_KEYS) {
    const scope = scopeKey(orgId, key);
    lastCloudPayloads.set(scope, serializePayload([]));
    versionByScope.set(scope, 0);
    rememberCloudDomain(orgId, key);
  }
  const { error: catalogError } = await client.from('catalog_products').delete().eq('organization_id', orgId);
  if (catalogError) return { success: false, error: `Store data was removed, but the public catalog could not be cleared: ${catalogError.message}` };
  return { success: true };
};

export const purgeAllLegacyOfflineData = async (setters = {}) => {
  SYNC_KEYS.filter(key => key !== 'SHOP_CONFIG').forEach(key => {
    try { localStorage.removeItem(`ALZINO_ERP_${key}`); } catch {}
  });
  try {
    await clearSsdIndexedDb();
    await clearAllProductImages();
  } catch (e) {
    console.debug('IndexedDB purge error:', e);
  }
  let cloudResult;
  try { cloudResult = await wipeAllDataFromCloud(); }
  catch (e) { cloudResult = { success: false, reason: e?.message || 'Cloud deletion failed.' }; }

  if (setters.setInventory) setters.setInventory([]);
  if (setters.setInvoices) setters.setInvoices([]);
  if (setters.setCustomers) setters.setCustomers([]);
  if (setters.setRepairJobs) setters.setRepairJobs([]);
  if (setters.setUsedPurchases) setters.setUsedPurchases([]);
  if (setters.setSuppliers) setters.setSuppliers([]);
  if (setters.setExpenses) setters.setExpenses([]);
  if (setters.setWarrantyClaims) setters.setWarrantyClaims([]);
  window.dispatchEvent(new Event('storage'));
  return { success: true, cloudResult };
};
