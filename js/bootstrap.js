// The app must be served by the local file service, not file:// or Live Server.
import { initialize } from './preferences.js';
const notice = document.getElementById('startup');
try {
  await initialize();
  if ('serviceWorker' in navigator) {
    // The folder edition never caches book responses. Retire any older Folio
    // worker at this dedicated origin; do not clear browser libraries.
    try {
      const registration = await navigator.serviceWorker.getRegistration();
      if (registration && registration.scope === new URL('./', location.href).href) await registration.unregister();
    } catch { /* no service worker is required */ }
  }
  if (notice) notice.hidden = true;
  await import('./main.js');
} catch (error) {
  console.error(error);
  if (notice) notice.textContent = 'Could not connect to Folio. Double-click Start-Folio.cmd or run node folio-local.cjs. ' + error.message;
}
