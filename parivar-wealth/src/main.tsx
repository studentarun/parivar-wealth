import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

// The confirmation mail of the backup login opens this app. Don't let it sign the admin out: drop that sign-in.
try {
  if (localStorage.getItem('pw-drive-setup') && /access_token=|error_code=/.test(location.hash)) history.replaceState(null, '', location.pathname + '#/more/backup')
} catch {
  /* storage blocked: nothing to protect */
}

// After a new version is deployed, an open page may ask for files that no longer exist: load the new version once.
window.addEventListener('vite:preloadError', (e) => {
  try {
    if (Date.now() - Number(sessionStorage.getItem('pw-reload') ?? 0) < 60000) return
    sessionStorage.setItem('pw-reload', String(Date.now()))
  } catch {
    return
  }
  e.preventDefault()
  location.reload()
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
