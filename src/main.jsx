import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { CHUNK_RELOAD_COOLDOWN_MS, shouldReloadAfterChunkFailure } from './utils/chunkReload.js'
import { getAuthenticatorIdentity } from './utils/authenticatorSession.js'
import { loadFromSsdIndexedDb } from './utils/syncAndStorageEngine.js'
import { orgScopedRecoveryKey, restoreMissingOrgRecoveryData } from './utils/orgScopedRecovery.js'

const CHUNK_RELOAD_KEY = 'ALZINO_ERP_CHUNK_RELOAD_AT'
let chunkReloadAttempted = false

window.addEventListener('vite:preloadError', event => {
  event.preventDefault()
  try {
    const lastReloadAt = window.sessionStorage.getItem(CHUNK_RELOAD_KEY)
    if (!shouldReloadAfterChunkFailure(lastReloadAt)) return
    window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()))
    chunkReloadAttempted = true
  } catch {
    if (chunkReloadAttempted) return
    chunkReloadAttempted = true
  }
  window.location.reload()
})

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(error => {
      console.error('Could not register the ALZINO app service worker:', error)
    })
  })
}

const root = createRoot(document.getElementById('root'))
const mountApplication = async () => {
  let identity = null
  try { identity = getAuthenticatorIdentity() } catch (error) {
    console.warn('The saved store session could not be checked before local recovery.', error)
  }
  if (identity?.organizationId) {
    let timeoutId
    try {
      const snapshot = await Promise.race([
        loadFromSsdIndexedDb(orgScopedRecoveryKey(identity.organizationId)),
        new Promise(resolve => { timeoutId = window.setTimeout(() => resolve(null), 1200) })
      ])
      restoreMissingOrgRecoveryData({
        snapshot,
        organizationId: identity.organizationId,
        storage: window.localStorage,
        keys: ['SHOP_CONFIG', 'INVENTORY', 'USED_PURCHASES', 'REPAIR_JOBS', 'CUSTOMERS', 'SUPPLIERS', 'EXPENSES', 'INVOICES', 'WARRANTY_CLAIMS', 'CUSTOM_TAXONOMY', 'CUSTOM_TECHNICIANS']
      })
    } catch (error) {
      console.warn('Local recovery snapshot could not be opened:', error)
    } finally {
      if (timeoutId) window.clearTimeout(timeoutId)
    }
  }
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}
mountApplication()

window.setTimeout(() => {
  try { window.sessionStorage.removeItem(CHUNK_RELOAD_KEY) } catch {}
  chunkReloadAttempted = false
}, CHUNK_RELOAD_COOLDOWN_MS)
