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

export const prepareCloudOverwrite = (options = {}, storageOptions = {}) => {
  const draft = createCloudOverwriteRecoveryDraft(options);
  if (!draft) return { canOverwrite: true, recoveryDraft: null };
  const recoveryDraft = persistCloudRecoveryDraft(draft, storageOptions);
  return { canOverwrite: Boolean(recoveryDraft), recoveryDraft };
};
