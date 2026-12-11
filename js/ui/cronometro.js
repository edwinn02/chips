import { DEFAULT_RACE_ID } from '../config.js';
import { state, persistRunnersAndConfig } from '../state.js';
import { escapeHtml, fullName, newId } from '../utils.js';
import { panamaParts } from '../timing.js';
import { submitOperation } from '../api.js';
import { showToast } from './toast.js';
import { playFeedback } from './sound.js';

const STOPWATCH_STORAGE_BASE = 'chip_stopwatch_session_v1';

function stopwatchKeyForRace(raceId) {
  const id = raceId || DEFAULT_RACE_ID;
  return id === DEFAULT_RACE_ID ? STOPWATCH_STORAGE_BASE : `${STOPWATCH_STORAGE_BASE}_${id}`;
}

function defaultSession() {
  return {
    running: false,
    startedAtEpoch: null,
    accumulatedMs: 0,
    lastMarkElapsedMs: 0,
    series: 1,
    sortByRanking: false,
    laps: []
  };
}

function migrateLap(raw) {
  const lap = { ...raw };
  if (lap.bib === undefined) {
    lap.bib = lap.label ? String(lap.label).trim() : '';
  }
  if (lap.synced === undefined) lap.synced = false;
  if (lap.penaltySec === undefined) lap.penaltySec = 0;
  return lap;
}

function loadSession(raceId = state.activeRaceId) {
  if (typeof localStorage === 'undefined') {
    return defaultSession();
  }
  try {
    const raw = localStorage.getItem(stopwatchKeyForRace(raceId));
    if (!raw) return defaultSession();
    const parsed = JSON.parse(raw);
    return {
      running: !!parsed.running,
      startedAtEpoch: parsed.startedAtEpoch || null,
      accumulatedMs: Number(parsed.accumulatedMs || 0),
      lastMarkElapsedMs: Number(parsed.lastMarkElapsedMs || 0),
      series: Number(parsed.series || 1),
      sortByRanking: !!parsed.sortByRanking,
      laps: Array.isArray(parsed.laps) ? parsed.laps.map(migrateLap) : []
    };
  } catch (_) {
    return defaultSession();
  }
}

let loadedRaceId = state.activeRaceId;
let sw = loadSession(loadedRaceId);
let rafId = null;
let wakeLockSentinel = null;
let lastDeleted = null;
let undoTimer = null;

function saveSession() {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(stopwatchKeyForRace(loadedRaceId), JSON.stringify(sw));
  } catch (_) {}
}

export function reloadStopwatchForActiveRace() {
  saveSession();
  stopRafLoop();
  releaseWakeLock();
  lastDeleted = null;
  clearTimeout(undoTimer);
  loadedRaceId = state.activeRaceId;
  sw = loadSession(loadedRaceId);
  renderStopwatchView();
}

async function acquireWakeLock() {
  if (typeof navigator === 'undefined' || !navigator.wakeLock) return;
  try {
    if (!wakeLockSentinel) {
      wakeLockSentinel = await navigator.wakeLock.request('screen');
      wakeLockSentinel.addEventListener('release', () => {
        wakeLockSentinel = null;
      });
    }
  } catch (_) {}
}

function releaseWakeLock() {
  if (!wakeLockSentinel) return;
  try {
    wakeLockSentinel.release();
  } catch (_) {}
  wakeLockSentinel = null;
}

export function handleStopwatchVisibility() {
  if (typeof document !== 'undefined' && document.visibilityState === 'visible' && sw.running) {
    acquireWakeLock();
  }
}

export function formatStopwatchMs(totalMs) {
  const safe = Math.max(0, Math.floor(totalMs || 0));
  const totalSec = Math.floor(safe / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const ms = safe % 1000;
  return (
    [h, m, s].map(n => String(n).padStart(2, '0')).join(':') +
    '.' +
    String(ms).padStart(3, '0')
  );
}

export function getEffectiveLapMs(lap) {
  const base = Math.max(0, Math.floor((lap && lap.totalMs) || 0));
  const penSec = Math.max(0, Number((lap && lap.penaltySec) || 0) || 0);
  return base + Math.round(penSec * 1000);
}

export function getStopwatchElapsedMs(nowEpoch = Date.now()) {
  if (sw.running && sw.startedAtEpoch !== null) {
    return sw.accumulatedMs + Math.max(0, nowEpoch - sw.startedAtEpoch);
  }
  return sw.accumulatedMs;
}

export function normalizeBibKey(rawBib) {
  const clean = String(rawBib || '').trim();
  if (!clean) return '';
  if (/^\d+$/.test(clean)) return String(parseInt(clean, 10));
  return clean.toLowerCase();
}

export function findRunnerByBib(rawBib, runnersList = state.runners) {
  const clean = String(rawBib || '').trim();
  if (!clean) return null;

  const exact = runnersList.find(r => String(r.bib || '').trim() === clean);
  if (exact) return exact;

  if (/^\d+$/.test(clean)) {
    const asNum = String(parseInt(clean, 10));
    const numMatch = runnersList.find(r => {
      const rb = String(r.bib || '').trim();
      return /^\d+$/.test(rb) && String(parseInt(rb, 10)) === asNum;
    });
    if (numMatch) return numMatch;
  }

  const firstToken = clean.split(/[\s\-·,]+/)[0];
  if (firstToken && firstToken !== clean) {
    return findRunnerByBib(firstToken, runnersList);
  }

  return null;
}

export function getDuplicateBibKeys(laps = sw.laps) {
  const counts = new Map();
  for (const lap of laps) {
    const key = normalizeBibKey(lap.bib);
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const dups = new Set();
  for (const [key, count] of counts.entries()) {
    if (count > 1) dups.add(key);
  }
  return dups;
}

function formatCaptureMeta(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString('es-PA', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
  const date = d.toLocaleDateString('es-PA', {
    day: '2-digit',
    month: 'short',
    year: 'numeric'
  });
  return `${time} · ${date}`;
}

function captureIsoToPanamaClock(iso) {
  const d = new Date(iso || Date.now());
  if (isNaN(d.getTime())) return '';
  const p = panamaParts(d);
  return `${p.hour}:${p.minute}:${p.second}.${p.cc}`;
}

function buildRunnerDisplayHtml(bibValue, matched, isDup, isSynced) {
  const clean = String(bibValue || '').trim();
  const dupBadge = isDup ? `<span class="sw-dup-badge">⚠ Dorsal duplicado</span>` : '';
  const syncBadge = isSynced ? `<span class="sw-sync-badge">☁ En Resultados</span>` : '';

  if (!clean) {
    return `<span class="sw-name-empty">Escribe el dorsal para mostrar el participante</span>`;
  }
  if (matched) {
    const name = fullName(matched) || '(Sin nombre en base)';
    const details = [matched.item, matched.age_group, matched.gender, matched.team]
      .filter(Boolean)
      .join(' · ');
    return `
      <span class="sw-name-found">${escapeHtml(name)}</span>
      ${details ? `<span class="sw-name-details">${escapeHtml(details)}</span>` : ''}
      ${dupBadge}
      ${syncBadge}
    `;
  }
  if (!state.runners.length) {
    return `<span class="sw-name-warn">Dorsal #${escapeHtml(clean)} · base de datos aún no cargada</span> ${dupBadge}`;
  }
  return `<span class="sw-name-warn">Dorsal #${escapeHtml(clean)} no encontrado en la base</span> ${dupBadge}`;
}

function updateDisplayNodes() {
  const mainEl = document.getElementById('sw-main-display');
  const lapLabelEl = document.getElementById('sw-current-lap-label');
  const lapTimeEl = document.getElementById('sw-current-lap-time');
  const seriesEl = document.getElementById('sw-series-badge');

  const elapsed = getStopwatchElapsedMs();
  const currentSplit = Math.max(0, elapsed - sw.lastMarkElapsedMs);
  const nextNum = sw.laps.filter(l => l.series === sw.series).length + 1;

  if (mainEl) mainEl.textContent = formatStopwatchMs(elapsed);
  if (lapLabelEl) lapLabelEl.textContent = `Marca ${String(nextNum).padStart(2, '0')}`;
  if (lapTimeEl) lapTimeEl.textContent = formatStopwatchMs(currentSplit);
  if (seriesEl) seriesEl.textContent = `SERIE ${String(sw.series).padStart(2, '0')}`;
}

function updateSyncButtonLabel() {
  const syncBtn = document.getElementById('btn-sw-sync');
  if (!syncBtn) return;
  const pendingCount = sw.laps.filter(l => !l.synced && findRunnerByBib(l.bib)).length;
  syncBtn.textContent = pendingCount > 0
    ? `☁ Guardar en Resultados (${pendingCount})`
    : '☁ Guardar en Resultados';
}

function updateUndoButtonUI() {
  const undoBtn = document.getElementById('btn-sw-undo');
  if (!undoBtn) return;
  undoBtn.style.display = lastDeleted ? 'inline-flex' : 'none';
}

function startRafLoop() {
  if (rafId !== null) return;
  const tick = () => {
    updateDisplayNodes();
    if (sw.running) {
      rafId = requestAnimationFrame(tick);
    } else {
      rafId = null;
    }
  };
  rafId = requestAnimationFrame(tick);
}

function stopRafLoop() {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}

export function updateStopwatchButtons() {
  const toggleBtn = document.getElementById('btn-sw-toggle');
  const markBtn = document.getElementById('btn-sw-mark');
  const sortBtn = document.getElementById('btn-sw-sort');

  if (toggleBtn) {
    toggleBtn.textContent = sw.running ? '⏸ Pausar' : (sw.accumulatedMs > 0 ? '▶ Reanudar' : '▶ Iniciar');
    toggleBtn.classList.toggle('is-running', sw.running);
  }
  if (markBtn) {
    markBtn.classList.toggle('is-ready', sw.running);
  }
  if (sortBtn) {
    sortBtn.textContent = sw.sortByRanking ? '🕒 Ver orden de llegada' : '🏆 Ver ranking';
  }
  updateSyncButtonLabel();
  updateUndoButtonUI();
}

export function toggleStopwatch() {
  if (sw.running) {
    sw.accumulatedMs = getStopwatchElapsedMs();
    sw.startedAtEpoch = null;
    sw.running = false;
    stopRafLoop();
    releaseWakeLock();
    playFeedback('capture');
  } else {
    sw.startedAtEpoch = Date.now();
    sw.running = true;
    startRafLoop();
    acquireWakeLock();
    playFeedback('start');
  }
  saveSession();
  updateStopwatchButtons();
  updateDisplayNodes();
}

export function markStopwatchLap() {
  if (!sw.running && sw.accumulatedMs === 0) {
    toggleStopwatch();
    showToast('▶ Cronómetro iniciado · presiona Espacio en cada llegada');
    return;
  }

  const nowEpoch = Date.now();
  const totalMs = getStopwatchElapsedMs(nowEpoch);
  const splitMs = Math.max(0, totalMs - sw.lastMarkElapsedMs);
  sw.lastMarkElapsedMs = totalMs;

  const seriesCount = sw.laps.filter(l => l.series === sw.series).length + 1;
  const lap = {
    id: newId(),
    num: sw.laps.length + 1,
    series: sw.series,
    seriesOrder: seriesCount,
    totalMs,
    splitMs,
    capturedAtIso: new Date(nowEpoch).toISOString(),
    bib: '',
    penaltySec: 0,
    synced: false
  };

  sw.laps.unshift(lap);
  saveSession();
  playFeedback('capture');

  const card = document.getElementById('sw-hero-card');
  if (card) {
    card.classList.remove('sw-flash');
    void card.offsetWidth;
    card.classList.add('sw-flash');
  }

  updateDisplayNodes();
  renderStopwatchLaps();
  updateSyncButtonLabel();
}

export function resetStopwatchClock() {
  const hadMarksInCurrentSeries = sw.laps.some(l => l.series === sw.series);
  sw.running = false;
  sw.startedAtEpoch = null;
  sw.accumulatedMs = 0;
  sw.lastMarkElapsedMs = 0;
  if (hadMarksInCurrentSeries) {
    sw.series += 1;
  }
  stopRafLoop();
  releaseWakeLock();
  saveSession();
  updateStopwatchButtons();
  updateDisplayNodes();
  showToast(
    hadMarksInCurrentSeries
      ? `Reloj en cero · listo para Serie ${String(sw.series).padStart(2, '0')} (marcas anteriores guardadas)`
      : 'Cronómetro reiniciado a 00:00:00.000'
  );
}

export function clearStopwatchSession() {
  if (!sw.laps.length && sw.accumulatedMs === 0) return;
  if (!confirm('¿Borrar todas las marcas de la sesión actual del cronómetro?')) return;
  sw = defaultSession();
  lastDeleted = null;
  stopRafLoop();
  releaseWakeLock();
  saveSession();
  updateStopwatchButtons();
  updateDisplayNodes();
  renderStopwatchLaps();
  showToast('Sesión del cronómetro limpiada');
}

export function toggleStopwatchRanking() {
  sw.sortByRanking = !sw.sortByRanking;
  saveSession();
  updateStopwatchButtons();
  renderStopwatchLaps();
}

function refreshAllNameBadgesInPlace() {
  const dups = getDuplicateBibKeys();
  for (const lap of sw.laps) {
    const nameBox = document.querySelector(`[data-sw-name-box="${CSS.escape(lap.id)}"]`);
    if (!nameBox) continue;
    const matched = findRunnerByBib(lap.bib);
    const isDup = dups.has(normalizeBibKey(lap.bib));
    nameBox.innerHTML = buildRunnerDisplayHtml(lap.bib, matched, isDup, lap.synced);
    const row = nameBox.closest('.sw-lap-row');
    if (row) row.classList.toggle('sw-lap-dup', isDup);
  }
}

export function updateStopwatchLapBib(lapId, newBib) {
  const lap = sw.laps.find(l => l.id === lapId);
  if (!lap) return;
  lap.bib = newBib;
  lap.synced = false;
  saveSession();
  refreshAllNameBadgesInPlace();
  updateSyncButtonLabel();
}

function buildTimeSubHtml(lap) {
  const penSec = Math.max(0, Number(lap.penaltySec || 0) || 0);
  if (penSec > 0) {
    return `Base ${formatStopwatchMs(lap.totalMs)} · <span class="sw-pen-tag">+${penSec}s</span>`;
  }
  return `+${formatStopwatchMs(lap.splitMs)}`;
}

export function updateStopwatchLapPenalty(lapId, rawPenaltySec) {
  const lap = sw.laps.find(l => l.id === lapId);
  if (!lap) return;
  const parsed = Number(rawPenaltySec);
  lap.penaltySec = !isNaN(parsed) && parsed > 0 ? Math.round(parsed * 100) / 100 : 0;
  lap.synced = false;
  saveSession();

  const totalEl = document.querySelector(`[data-sw-total-id="${CSS.escape(lapId)}"]`);
  const subEl = document.querySelector(`[data-sw-sub-id="${CSS.escape(lapId)}"]`);
  if (totalEl) totalEl.textContent = formatStopwatchMs(getEffectiveLapMs(lap));
  if (subEl) subEl.innerHTML = buildTimeSubHtml(lap);
  refreshAllNameBadgesInPlace();
  updateSyncButtonLabel();
}

export function addStopwatchLapPenalty(lapId, deltaSec = 5) {
  const lap = sw.laps.find(l => l.id === lapId);
  if (!lap) return;
  const next = Math.max(0, (Number(lap.penaltySec || 0) || 0) + Number(deltaSec || 0));
  lap.penaltySec = Math.round(next * 100) / 100;
  lap.synced = false;
  saveSession();

  const input = document.querySelector(`input[data-sw-pen-id="${CSS.escape(lapId)}"]`);
  if (input) input.value = lap.penaltySec > 0 ? String(lap.penaltySec) : '';
  const totalEl = document.querySelector(`[data-sw-total-id="${CSS.escape(lapId)}"]`);
  const subEl = document.querySelector(`[data-sw-sub-id="${CSS.escape(lapId)}"]`);
  if (totalEl) totalEl.textContent = formatStopwatchMs(getEffectiveLapMs(lap));
  if (subEl) subEl.innerHTML = buildTimeSubHtml(lap);
  refreshAllNameBadgesInPlace();
  updateSyncButtonLabel();
  if (sw.sortByRanking) renderStopwatchLaps();
}

export function deleteStopwatchLap(lapId) {
  const index = sw.laps.findIndex(l => l.id === lapId);
  if (index < 0) return;
  const [removed] = sw.laps.splice(index, 1);
  lastDeleted = { lap: removed, index };
  clearTimeout(undoTimer);
  undoTimer = setTimeout(() => {
    lastDeleted = null;
    updateUndoButtonUI();
  }, 10000);

  saveSession();
  updateDisplayNodes();
  renderStopwatchLaps();
  updateStopwatchButtons();
  showToast('Marca eliminada · puedes tocar "Deshacer" durante 10 segundos');
}

export function undoDeleteStopwatchLap() {
  if (!lastDeleted) return;
  const { lap, index } = lastDeleted;
  const safeIndex = Math.min(index, sw.laps.length);
  sw.laps.splice(safeIndex, 0, lap);
  lastDeleted = null;
  clearTimeout(undoTimer);
  saveSession();
  updateDisplayNodes();
  renderStopwatchLaps();
  updateStopwatchButtons();
  showToast('Marca restaurada');
}

/**
 * Sincroniza los tiempos netos del Cronómetro hacia Resultados locales y Google Sheets.
 */
export async function syncStopwatchToSheets({ onAfterSync } = {}) {
  const candidates = sw.laps
    .map(lap => ({ lap, runner: findRunnerByBib(lap.bib) }))
    .filter(item => !!item.runner);

  if (!candidates.length) {
    showToast('Asigna al menos un dorsal válido de tu base de datos antes de guardar en Resultados', true);
    return;
  }

  const dups = getDuplicateBibKeys();
  if (dups.size > 0) {
    const dupList = Array.from(dups).map(b => `#${b}`).join(', ');
    if (!confirm(`Atención: hay dorsales repetidos (${dupList}). Si continúas, se enviará el mejor (menor) tiempo de cada dorsal repetido. ¿Continuar?`)) {
      return;
    }
  }

  // Por cada dorsal único, conservar el menor tiempo efectivo (base + penalidad)
  const bestByBib = new Map();
  for (const item of candidates) {
    const bib = item.runner.bib;
    const prev = bestByBib.get(bib);
    if (!prev || getEffectiveLapMs(item.lap) < getEffectiveLapMs(prev.lap)) {
      bestByBib.set(bib, item);
    }
  }

  const entries = [];
  for (const { lap, runner } of bestByBib.values()) {
    const effectiveMs = getEffectiveLapMs(lap);
    const penaltySec = Math.max(0, Number(lap.penaltySec || 0) || 0);
    const netTime = formatStopwatchMs(effectiveMs);
    const arrivalTime = captureIsoToPanamaClock(lap.capturedAtIso);
    const arrivalTs = lap.capturedAtIso || new Date().toISOString();

    runner.net_time = netTime;
    runner.penalty_sec = penaltySec;
    runner.arrival_time = arrivalTime;
    runner.arrival_timestamp = arrivalTs;

    state.pendingLocalEdits[runner.bib] = {
      ...state.pendingLocalEdits[runner.bib],
      net_time: netTime,
      penalty_sec: penaltySec,
      arrival_time: arrivalTime,
      arrival_timestamp: arrivalTs,
      expectedVersion: runner.version || 0,
      updatedAt: Date.now()
    };

    entries.push({
      bib: runner.bib,
      net_time: netTime,
      penalty_sec: penaltySec,
      arrival_time: arrivalTime,
      arrival_timestamp: arrivalTs
    });
  }

  persistRunnersAndConfig();

  // Marcar como sincronizadas localmente
  for (const { lap } of bestByBib.values()) {
    lap.synced = true;
  }
  saveSession();
  renderStopwatchLaps();
  updateSyncButtonLabel();
  if (onAfterSync) onAfterSync();

  if (!state.gasUrl) {
    playFeedback('ok');
    showToast(`✓ ${entries.length} tiempo(s) guardados en Resultados locales (conecta Google Sheets para sincronizar en la nube)`);
    return;
  }

  try {
    const result = await submitOperation(
      'syncStopwatchResults',
      { entries },
      { description: `Sincronizar ${entries.length} tiempos del cronómetro` }
    );
    playFeedback('ok');
    if (result && result.queued) {
      showToast(`✓ ${entries.length} tiempo(s) guardados en Resultados y encolados para Google Sheets`);
    } else {
      showToast(`☁ ${result.updatedCount || entries.length} tiempo(s) sincronizados con Google Sheets y Resultados`);
    }
  } catch (err) {
    if (err.serverRejected && err.message && err.message.includes('Acción no reconocida')) {
      showToast('Actualiza CodigoAppsScript.gs en tu Google Sheet (Nueva versión) para sincronizar tiempos del Cronómetro a la nube. Ya están visibles en Resultados locales.', true);
    }
  }
}

export function renderStopwatchLaps() {
  const list = document.getElementById('sw-laps-list');
  const countEl = document.getElementById('sw-session-count');
  if (!list) return;

  if (document.activeElement && list.contains(document.activeElement)) {
    return;
  }

  if (countEl) {
    const dbInfo = state.runners.length ? `${state.runners.length} corredores en base` : 'sin base cargada';
    countEl.textContent = sw.laps.length
      ? `${sw.laps.length} marca${sw.laps.length === 1 ? '' : 's'} · ${dbInfo} · guardado en este navegador`
      : `Guardado automáticamente · ${dbInfo} · presiona Espacio para marcar`;
  }

  if (!sw.laps.length) {
    list.innerHTML = `
      <div class="empty-state" style="padding:32px 16px;">
        <div class="display" style="font-size:22px;">Sin marcas todavía</div>
        <p>Presiona <strong>Enter</strong> (o <strong>Iniciar</strong>) y luego toca <strong>Espacio</strong> cada vez que cruce un corredor.</p>
      </div>
    `;
    return;
  }

  const dups = getDuplicateBibKeys();
  const multipleSeries = new Set(sw.laps.map(l => l.series)).size > 1;
  const ordered = sw.sortByRanking
    ? [...sw.laps].sort((a, b) => getEffectiveLapMs(a) - getEffectiveLapMs(b))
    : sw.laps;

  list.innerHTML = ordered
    .map((lap, idx) => {
      const badgeNum = sw.sortByRanking
        ? `${idx + 1}°`
        : String(lap.num).padStart(2, '0');
      const bibVal = lap.bib || '';
      const penSec = Math.max(0, Number(lap.penaltySec || 0) || 0);
      const effectiveMs = getEffectiveLapMs(lap);
      const matched = findRunnerByBib(bibVal);
      const isDup = dups.has(normalizeBibKey(bibVal));
      const safeId = escapeHtml(lap.id);
      const seriesTag = multipleSeries
        ? `<span class="sw-series-tag">S${String(lap.series).padStart(2, '0')}</span>`
        : '';

      return `
        <div class="sw-lap-row ${isDup ? 'sw-lap-dup' : ''}">
          <div class="sw-lap-num ${sw.sortByRanking && idx < 3 ? 'sw-medal-' + (idx + 1) : ''}">${badgeNum}</div>
          <div class="sw-lap-bib-wrap">
            ${seriesTag}
            <input
              type="text"
              inputmode="numeric"
              class="sw-bib-input mono"
              data-sw-bib-id="${safeId}"
              value="${escapeHtml(bibVal)}"
              placeholder="# Dorsal"
              autocomplete="off"
            >
          </div>
          <div class="sw-lap-center">
            <div class="sw-runner-name-box" data-sw-name-box="${safeId}">
              ${buildRunnerDisplayHtml(bibVal, matched, isDup, lap.synced)}
            </div>
            <div class="sw-lap-meta">
              <span>${escapeHtml(formatCaptureMeta(lap.capturedAtIso))}</span>
            </div>
          </div>
          <div class="sw-pen-wrap" title="Penalidad en segundos">
            <input
              type="number"
              min="0"
              step="1"
              inputmode="decimal"
              class="sw-pen-input mono"
              data-sw-pen-id="${safeId}"
              value="${penSec > 0 ? escapeHtml(String(penSec)) : ''}"
              placeholder="+0s"
              aria-label="Segundos de penalidad"
            >
            <button type="button" class="btn btn-sm btn-ghost sw-pen-btn" data-action="sw-add-penalty" data-lap-id="${safeId}" data-delta="5" title="Sumar 5 segundos">+5s</button>
          </div>
          <div class="sw-lap-times">
            <div class="sw-lap-total mono" data-sw-total-id="${safeId}">${formatStopwatchMs(effectiveMs)}</div>
            <div class="sw-lap-split mono" data-sw-sub-id="${safeId}">${buildTimeSubHtml(lap)}</div>
          </div>
          <button type="button" class="btn btn-sm btn-ghost sw-lap-del" data-action="sw-delete-lap" data-lap-id="${safeId}" title="Eliminar marca">✕</button>
        </div>
      `;
    })
    .join('');
}

export function exportStopwatchExcel() {
  if (!window.XLSX) {
    showToast('No se pudo cargar la librería de Excel. Verifica tu conexión a internet.', true);
    return;
  }
  if (!sw.laps.length) {
    showToast('No hay marcas en el cronómetro para exportar', true);
    return;
  }

  const byOrder = [...sw.laps].reverse();
  const byRanking = [...sw.laps].sort((a, b) => getEffectiveLapMs(a) - getEffectiveLapMs(b));

  const mapRow = (lap, idx, isRanking) => {
    const matched = findRunnerByBib(lap.bib);
    const penSec = Math.max(0, Number(lap.penaltySec || 0) || 0);
    return {
      [isRanking ? 'Posición' : '#']: idx + 1,
      'Serie': `Serie ${String(lap.series).padStart(2, '0')}`,
      'Dorsal': matched ? matched.bib : (lap.bib || ''),
      'Nombre': matched ? fullName(matched) : '',
      'Heat / Prueba': matched ? (matched.item || '') : '',
      'Categoría': matched ? (matched.age_group || '') : '',
      'Género': matched ? (matched.gender || '') : '',
      'Equipo': matched ? (matched.team || '') : '',
      'Tiempo Base': formatStopwatchMs(lap.totalMs),
      'Penalidad (s)': penSec,
      'Tiempo Final': formatStopwatchMs(getEffectiveLapMs(lap)),
      'Parcial (+dif)': formatStopwatchMs(lap.splitMs),
      'Hora de captura': formatCaptureMeta(lap.capturedAtIso)
    };
  };

  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(
    wb,
    window.XLSX.utils.json_to_sheet(byRanking.map((l, i) => mapRow(l, i, true))),
    'Ranking_Tiempos'
  );
  window.XLSX.utils.book_append_sheet(
    wb,
    window.XLSX.utils.json_to_sheet(byOrder.map((l, i) => mapRow(l, i, false))),
    'Orden_Captura'
  );

  const raceTitle = (state.raceConfig.raceName || 'Cronometro').replace(/[^a-zA-Z0-9_-]/g, '_');
  window.XLSX.writeFile(wb, `Cronometro_${raceTitle}_${new Date().toISOString().slice(0, 10)}.xlsx`);
  showToast(`Excel del cronómetro exportado (${sw.laps.length} marcas)`);
}

export function exportStopwatchPdf() {
  if (!window.jspdf) {
    showToast('No se pudo cargar la librería de PDF. Verifica tu conexión a internet.', true);
    return;
  }
  if (!sw.laps.length) {
    showToast('No hay marcas en el cronómetro para exportar', true);
    return;
  }

  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'pt', format: 'letter' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 44;
  let y = 52;

  if (state.appLogoBase64) {
    try {
      const props = doc.getImageProperties(state.appLogoBase64);
      const scale = Math.min(115 / props.width, 44 / props.height, 1);
      const w = props.width * scale;
      const h = props.height * scale;
      doc.addImage(state.appLogoBase64, props.fileType, pageWidth - marginX - w, 36, w, h);
    } catch (_) {}
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.text(state.raceConfig.raceName || 'Resultados de Cronómetro', marginX, y);
  y += 18;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(95);
  doc.text(`Ranking por menor tiempo · Generado: ${new Date().toLocaleString('es-PA')}`, marginX, y);
  y += 22;
  doc.setTextColor(0);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('Pos.', marginX, y);
  doc.text('Dorsal', marginX + 34, y);
  doc.text('Participante', marginX + 86, y);
  doc.text('Tiempo', pageWidth - marginX, y, { align: 'right' });
  y += 6;
  doc.setDrawColor(190);
  doc.line(marginX, y, pageWidth - marginX, y);
  y += 16;

  const ranked = [...sw.laps].sort((a, b) => getEffectiveLapMs(a) - getEffectiveLapMs(b));
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10.5);

  ranked.forEach((lap, idx) => {
    if (y > pageHeight - 44) {
      doc.addPage();
      y = 52;
    }
    const matched = findRunnerByBib(lap.bib);
    const penSec = Math.max(0, Number(lap.penaltySec || 0) || 0);
    const penNote = penSec > 0 ? ` (+${penSec}s pen.)` : '';
    const bibCol = matched ? `#${matched.bib}` : (lap.bib ? `#${lap.bib}` : '—');
    const nameCol = matched
      ? `${fullName(matched) || '(Sin nombre)'}${matched.age_group ? ' · ' + matched.age_group : ''}${penNote}`
      : `${lap.bib ? '(No encontrado en base)' : `Marca ${String(lap.num).padStart(2, '0')}`}${penNote}`;

    doc.setFont('helvetica', 'bold');
    doc.text(`${idx + 1}°`, marginX, y);
    doc.setFont('helvetica', 'normal');
    doc.text(bibCol, marginX + 34, y);
    doc.text(nameCol.slice(0, 54), marginX + 86, y);
    doc.setFont('helvetica', 'bold');
    doc.text(formatStopwatchMs(getEffectiveLapMs(lap)), pageWidth - marginX, y, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    y += 18;
  });

  const raceTitle = (state.raceConfig.raceName || 'Cronometro').replace(/[^a-zA-Z0-9_-]/g, '_');
  doc.save(`Cronometro_Ranking_${raceTitle}_${new Date().toISOString().slice(0, 10)}.pdf`);
  showToast('PDF del cronómetro descargado');
}

export function renderStopwatchView() {
  updateStopwatchButtons();
  updateDisplayNodes();
  renderStopwatchLaps();
  if (sw.running) {
    startRafLoop();
    acquireWakeLock();
  }
}
