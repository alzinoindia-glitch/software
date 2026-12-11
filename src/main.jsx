import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { CHUNK_RELOAD_COOLDOWN_MS, shouldReloadAfterChunkFailure } from './utils/chunkReload.js'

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

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

window.setTimeout(() => {
  try { window.sessionStorage.removeItem(CHUNK_RELOAD_KEY) } catch {}
  chunkReloadAttempted = false
}, CHUNK_RELOAD_COOLDOWN_MS)
