const TOKEN_KEY = 'ALZINO_ERP_AUTHENTICATOR_TOKEN';
const ROLE_KEY = 'ALZINO_ERP_AUTHENTICATOR_PORTAL';
const SESSION_KEY = 'ALZINO_ERP_SUPABASE_AUTH_SESSION';

const decodeJwtPayload = token => {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const decoded = atob(payload.padEnd(Math.ceil(payload.length / 4) * 4, '='));
    return JSON.parse(decodeURIComponent(Array.from(decoded, char => `%${char.charCodeAt(0).toString(16).padStart(2, '0')}`).join('')));
  } catch {
    return null;
  }
};

const getStorage = () => {
  try { return typeof window !== 'undefined' ? window.sessionStorage : null; } catch { return null; }
};

const hasRefreshableSession = (storage, accessToken) => {
  try {
    const session = JSON.parse(storage?.getItem(SESSION_KEY) || 'null');
    return Boolean(session?.refresh_token && session?.access_token === accessToken);
  } catch {
    return false;
  }
};

export const getAuthenticatorAccessToken = () => {
  const storage = getStorage();
  const token = storage?.getItem(TOKEN_KEY) || '';
  const claims = decodeJwtPayload(token);
  if (!token || !claims?.exp || !hasRefreshableSession(storage, token) || claims.exp <= Math.floor(Date.now() / 1000)) {
    if (token) clearAuthenticatorSession();
    return null;
  }
  return token;
};

export const getAuthenticatorIdentity = () => {
  const token = getAuthenticatorAccessToken();
  if (!token) return null;
  const claims = decodeJwtPayload(token);
  const metadata = claims?.app_metadata || {};
  if (!claims?.sub || !metadata.organization_id || !['admin', 'cashier'].includes(metadata.portal)) return null;
  return {
    id: claims.sub,
    organizationId: metadata.organization_id,
    portal: metadata.portal,
    staffRole: metadata.staff_role,
    expiresAt: claims.exp
  };
};

export const needsAuthenticatorLogin = (portal) => getAuthenticatorIdentity()?.portal !== portal;

export const storeAuthenticatorSession = (session, portal) => {
  const storage = getStorage();
  if (!storage || !session || !['admin', 'cashier'].includes(portal)) throw new Error('Could not save the authenticator session.');
  const normalizedSession = typeof session === 'string' ? { access_token: session } : session;
  const accessToken = normalizedSession.access_token;
  const claims = decodeJwtPayload(accessToken);
  if (!normalizedSession.refresh_token || !claims?.exp || claims.exp <= Math.floor(Date.now() / 1000) || claims?.app_metadata?.portal !== portal || !claims?.sub || !claims?.app_metadata?.organization_id) {
    throw new Error('The server returned an invalid or expired session. Try a fresh code.');
  }
  storage.setItem(SESSION_KEY, JSON.stringify(normalizedSession));
  storage.setItem(TOKEN_KEY, accessToken);
  storage.setItem(ROLE_KEY, portal);
  window.dispatchEvent(new CustomEvent('alzino-cloud-auth-changed', { detail: { portal } }));
};

export const clearAuthenticatorSession = () => {
  const storage = getStorage();
  storage?.removeItem(SESSION_KEY);
  storage?.removeItem(TOKEN_KEY);
  storage?.removeItem(ROLE_KEY);
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('alzino-cloud-auth-changed'));
};

// Supabase owns refresh-token rotation. This tab-scoped adapter mirrors its
// refreshed access token for the ERP's synchronous identity checks.
export const authenticatorSessionStorage = {
  getItem: () => getStorage()?.getItem(SESSION_KEY) ?? null,
  setItem: (_key, value) => {
    const storage = getStorage();
    if (!storage) return;
    storage.setItem(SESSION_KEY, value);
    try {
      const session = JSON.parse(value);
      const claims = decodeJwtPayload(session?.access_token || '');
      const portal = claims?.app_metadata?.portal;
      if (!session?.refresh_token || !['admin', 'cashier'].includes(portal)) return;
      storage.setItem(TOKEN_KEY, session.access_token);
      storage.setItem(ROLE_KEY, portal);
      if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('alzino-cloud-auth-changed', { detail: { portal } }));
    } catch {}
  },
  removeItem: () => {
    const portal = getStorage()?.getItem(ROLE_KEY);
    clearAuthenticatorSession();
    if (portal && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('alzino-cloud-auth-expired', { detail: { portal } }));
    }
  }
};

export const getAuthenticatorPortal = () => getStorage()?.getItem(ROLE_KEY) || null;
