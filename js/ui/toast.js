import { state, persistLogo } from '../state.js';

let toastTimer = null;

export function showToast(msg, isError = false) {
  const t = document.getElementById('toast');
  const msgEl = document.getElementById('toast-msg');
  if (!t || !msgEl) return;
  msgEl.textContent = msg;
  t.classList.toggle('error', !!isError);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
}

export function setSyncStatus(statusClass, text) {
  const el = document.getElementById('sync-status');
  const textEl = document.getElementById('sync-status-text');
  if (!el || !textEl) return;
  el.classList.remove('ok', 'error', 'syncing', 'warn');
  if (statusClass) el.classList.add(statusClass);
  textEl.textContent = text;
}

export function updateOfflineBadge() {
  const b = document.getElementById('offline-status');
  const t = document.getElementById('offline-status-text');
  if (!b || !t) return;
  if (state.offlineQueue.length) {
    b.style.display = 'flex';
    t.textContent = `${state.offlineQueue.length} pendientes (Offline)`;
  } else {
    b.style.display = 'none';
  }
}

export function updateConnBadge() {
  const badge = document.getElementById('conn-badge');
  if (!badge) return;
  if (state.gasUrl) {
    badge.textContent = 'Conectado';
    badge.className = 'config-badge ok';
  } else {
    badge.textContent = 'No configurado';
    badge.className = 'config-badge warn';
  }
}

export function updateClockStatus() {
  const diff = Math.round(state.serverClockOffsetMs / 1000);
  const text = state.clockIsSynced
    ? `Hora oficial del servidor en Panamá · ajuste del dispositivo: ${diff >= 0 ? '+' : ''}${diff}s`
    : 'Hora de Panamá calculada localmente · pendiente de confirmar con el servidor';
  const color = state.clockIsSynced ? 'var(--green)' : 'var(--amber)';

  for (const id of ['clock-status', 'cp-clock-status']) {
    const el = document.getElementById(id);
    if (el) {
      el.textContent = text;
      el.style.color = color;
    }
  }
}

export function applyLogo() {
  const img1 = document.getElementById('app-logo');
  const badge = document.getElementById('app-logo-badge');
  const img2 = document.getElementById('print-logo');
  if (!img1 || !badge) return;
  if (state.appLogoBase64) {
    img1.src = state.appLogoBase64;
    img1.style.display = 'block';
    badge.style.display = 'none';
    if (img2) {
      img2.src = state.appLogoBase64;
      img2.style.display = 'inline-block';
    }
  } else {
    img1.style.display = 'none';
    badge.style.display = 'flex';
    if (img2) img2.style.display = 'none';
  }
}

export function removeLogo() {
  persistLogo('');
  applyLogo();
}
