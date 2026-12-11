const serialize = value => JSON.stringify(value ?? []);

const hasRecoverableContent = value => Array.isArray(value)
  ? value.length > 0
  : Boolean(value && typeof value === 'object' && Object.keys(value).length > 0);

/**
 * Preserve a non-empty local domain snapshot before cloud hydration replaces
 * it. This covers devices whose pending-write marker was lost or cleared.
 */
export const createCloudOverwriteRecoveryDraft = ({ key, localPayload, cloudPayload, savedAt = new Date().toISOString() } = {}) => {
  if (!key || !hasRecoverableContent(localPayload) || serialize(localPayload) === serialize(cloudPayload)) return null;
  return {
    key,
    payload: localPayload,
    savedAt,
    reason: 'cloud-snapshot-replaced-local-copy'
  };
};

export const persistCloudRecoveryDraft = (draft, { storage, now = Date.now } = {}) => {
  if (storage === undefined) {
    try { storage = globalThis.localStorage; } catch { return null; }
  }
  if (!draft || !storage) return null;
  const baseKey = `ALZINO_ERP_SYNC_RECOVERY_${String(draft.key).replace(/[^a-z0-9_-]/gi, '-')}_${now()}`;
  let storageKey = baseKey;
  let suffix = 1;
  const savedDraft = { ...draft, storageKey };
  try {
    while (storage.getItem?.(storageKey) != null) {
      storageKey = `${baseKey}_${suffix++}`;
      savedDraft.storageKey = storageKey;
    }
    storage.setItem(storageKey, JSON.stringify(savedDraft));
    return savedDraft;
  } catch {
    return null;
  }
};

const openRecoveryDatabase = () => new Promise((resolve, reject) => {
  if (!globalThis.indexedDB) return reject(new Error('IndexedDB is unavailable.'));
  const request = indexedDB.open('alzino-cloud-recovery', 1);
  request.onupgradeneeded = () => {
    if (!request.result.objectStoreNames.contains('drafts')) request.result.createObjectStore('drafts', { keyPath: 'storageKey' });
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error || new Error('Could not open local recovery storage.'));
});

export const persistCloudRecoveryDraftWithFallback = async (draft, { storage, now = Date.now } = {}) => {
  const savedLocal = persistCloudRecoveryDraft(draft, { storage, now });
  if (savedLocal) return savedLocal;
  if (!draft || !hasRecoverableContent(draft.payload)) return null;
  let db;
  try {
    db = await openRecoveryDatabase();
    const savedDraft = {
      ...draft,
      storageKey: `ALZINO_ERP_SYNC_RECOVERY_${String(draft.key).replace(/[^a-z0-9_-]/gi, '-')}_${now()}`,
      storageType: 'indexedDB'
    };
    await new Promise((resolve, reject) => {
      const transaction = db.transaction('drafts', 'readwrite');
      transaction.objectStore('drafts').put(savedDraft);
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error || new Error('Could not save the local recovery copy.'));
      transaction.onabort = () => reject(transaction.error || new Error('Recovery copy save was aborted.'));
    });
    return savedDraft;
  } catch {
    return null;
  } finally {
    db?.close();
  }
};

export const loadCloudRecoveryDrafts = async () => {
  const drafts = [];
  try {
    Object.keys(localStorage).filter(key => key.startsWith('ALZINO_ERP_SYNC_RECOVERY_')).forEach(key => {
      try {
        const draft = JSON.parse(localStorage.getItem(key));
        if (draft?.key && draft?.payload != null) drafts.push(draft);
      } catch {}
    });
  } catch {}
  let db;
  try {
    db = await openRecoveryDatabase();
    const indexedDrafts = await new Promise((resolve, reject) => {
      const request = db.transaction('drafts', 'readonly').objectStore('drafts').getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error || new Error('Could not load local recovery copies.'));
    });
    drafts.push(...indexedDrafts.filter(draft => draft?.key && draft?.payload != null));
  } catch {} finally {
    db?.close();
  }
  return [...new Map(drafts.map(draft => [draft.storageKey, draft])).values()];
};

export const prepareCloudOverwriteWithFallback = async (options = {}, storageOptions = {}) => {
  const draft = createCloudOverwriteRecoveryDraft(options);
  if (!draft) return { canOverwrite: true, recoveryDraft: null };
  const recoveryDraft = await persistCloudRecoveryDraftWithFallback(draft, storageOptions);
  return { canOverwrite: Boolean(recoveryDraft), recoveryDraft };
};

export const prepareCloudOverwrite = (options = {}, storageOptions = {}) => {
  const draft = createCloudOverwriteRecoveryDraft(options);
  if (!draft) return { canOverwrite: true, recoveryDraft: null };
  const recoveryDraft = persistCloudRecoveryDraft(draft, storageOptions);
  return { canOverwrite: Boolean(recoveryDraft), recoveryDraft };
};
