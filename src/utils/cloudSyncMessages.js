/** Keep Supabase/network internals out of store-owner UI messages. */
export const getCloudSyncMessage = (error, { online = true, operation = 'sync' } = {}) => {
  if (!online || error?.name === 'OfflineError') {
    return 'No internet connection. Your changes are saved on this device and will sync when you reconnect.';
  }

  const details = `${error?.name || ''} ${error?.message || error || ''}`.toLowerCase();
  if (/jwt|token|session expired|not authenticated|auth session/.test(details)) {
    return 'Your cloud sign-in needs refreshing. Sign in again to continue syncing; your device data is kept.';
  }
  if (/permission denied|row-level security|not allowed|forbidden/.test(details)) {
    return 'Cloud access needs attention. Your device data is kept; ask the store administrator to check access.';
  }

  return operation === 'load'
    ? 'The latest store data could not be loaded. Nothing was changed. Check your connection and retry before editing.'
    : 'Cloud sync is temporarily unavailable. Your changes are saved on this device and will retry automatically.';
};
