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
    round: 1,
    autoResetOnMark: true,
    viewMode: 'capture', // 'capture' | 'best' | 'sum'
    roundFilter: 'all',
    laps: []
  };
}

function migrateLap(raw) {
  const lap = { ...raw };
  if (lap.bib === undefined) {
    lap.bib = lap.label ? String(lap.label).trim() : '';
  }
  if (lap.round === undefined) {
    lap.round = Number(lap.series || 1);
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
    const migratedViewMode = parsed.viewMode
      ? parsed.viewMode
      : (parsed.sortByRanking ? 'best' : 'capture');
    return {
      running: !!parsed.running,
      startedAtEpoch: parsed.startedAtEpoch || null,
      accumulatedMs: Number(parsed.accumulatedMs || 0),
      lastMarkElapsedMs: Number(parsed.lastMarkElapsedMs || 0),
      round: Number(parsed.round || parsed.series || 1),
      autoResetOnMark: parsed.autoResetOnMark !== undefined ? !!parsed.autoResetOnMark : true,
      viewMode: migratedViewMode,
      roundFilter: parsed.roundFilter || 'all',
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

/**
 * Detecta dorsales repetidos dentro de la MISMA ronda (un mismo dorsal en R1 y R2 es válido).
 */
export function getDuplicateBibKeys(laps = sw.laps) {
  const counts = new Map();
  for (const lap of laps) {
    const key = normalizeBibKey(lap.bib);
    if (!key) continue;
    const round = Number(lap.round || lap.series || 1);
    const composite = `${round}::${key}`;
    counts.set(composite, (counts.get(composite) || 0) + 1);
  }
  const dups = new Set();
  for (const [composite, count] of counts.entries()) {
    if (count > 1) dups.add(composite);
  }
  return dups;
}

function isLapDuplicateInRound(lap, dupSet) {
  const key = normalizeBibKey(lap.bib);
  if (!key) return false;
  const round = Number(lap.round || lap.series || 1);
  return dupSet.has(`${round}::${key}`);
}

/**
 * Agrupa marcas por corredor a través de todas las rondas (R1..RN) y calcula
 * Mejor Ronda y Suma Total de Rondas.
 */
export function computeRoundRankings(laps = sw.laps, runnersList = state.runners, mode = 'best') {
  const roundsSet = new Set();
  const byRunner = new Map();

  for (const lap of laps) {
    const round = Number(lap.round || lap.series || 1);
    roundsSet.add(round);

    const bibRaw = String(lap.bib || '').trim();
    const key = bibRaw ? normalizeBibKey(bibRaw) : `anon_${lap.id}`;
    const runner = bibRaw ? findRunnerByBib(bibRaw, runnersList) : null;
    const effMs = getEffectiveLapMs(lap);
    const penSec = Math.max(0, Number(lap.penaltySec || 0) || 0);

    if (!byRunner.has(key)) {
      byRunner.set(key, {
        key,
        bib: runner ? runner.bib : bibRaw,
        runner,
        byRound: {},
        penByRound: {},
        latestCapturedAt: lap.capturedAtIso || '',
        totalPenaltySec: 0
      });
    }
    const rec = byRunner.get(key);
    if (!rec.runner && runner) {
      rec.runner = runner;
      rec.bib = runner.bib;
    }
    if (rec.byRound[round] === undefined || effMs < rec.byRound[round]) {
      rec.byRound[round] = effMs;
      rec.penByRound[round] = penSec;
    }
    if ((lap.capturedAtIso || '') > rec.latestCapturedAt) {
      rec.latestCapturedAt = lap.capturedAtIso || '';
    }
  }

  const rounds = Array.from(roundsSet).sort((a, b) => a - b);
  const rows = [];
  for (const rec of byRunner.values()) {
    const roundValues = Object.values(rec.byRound);
    if (!roundValues.length) continue;
    const bestMs = Math.min(...roundValues);
    const sumMs = roundValues.reduce((acc, v) => acc + v, 0);
    const totalPen = Object.values(rec.penByRound).reduce((acc, v) => acc + v, 0);
    rows.push({
      ...rec,
      roundsCount: roundValues.length,
      bestMs,
      sumMs,
      totalPenaltySec: Math.round(totalPen * 100) / 100
    });
  }

  if (mode === 'sum') {
    rows.sort((a, b) => {
      if (b.roundsCount !== a.roundsCount) return b.roundsCount - a.roundsCount;
      return a.sumMs - b.sumMs;
    });
  } else {
    rows.sort((a, b) => a.bestMs - b.bestMs);
  }

  return { rounds, rows };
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

function buildRunnerDisplayHtml(bibValue, matched, isDup, isSynced, roundNum) {
  const clean = String(bibValue || '').trim();
  const dupBadge = isDup ? `<span class="sw-dup-badge">⚠ Repetido en R${roundNum}</span>` : '';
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
  const roundEl = document.getElementById('sw-series-badge');
  const prevBtn = document.getElementById('btn-sw-prev-round');

  const elapsed = getStopwatchElapsedMs();
  const currentSplit = Math.max(0, elapsed - sw.lastMarkElapsedMs);
  const roundCount = sw.laps.filter(l => Number(l.round || 1) === sw.round).length;

  if (mainEl) mainEl.textContent = formatStopwatchMs(elapsed);
  if (lapLabelEl) {
    lapLabelEl.textContent = sw.autoResetOnMark
      ? `Ronda ${sw.round} · Pasada ${String(roundCount + 1).padStart(2, '0')}`
      : `Marca ${String(roundCount + 1).padStart(2, '0')}`;
  }
  if (lapTimeEl) lapTimeEl.textContent = formatStopwatchMs(currentSplit);
  if (roundEl) roundEl.textContent = `RONDA ${String(sw.round).padStart(2, '0')}`;
  if (prevBtn) prevBtn.disabled = sw.round <= 1;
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

function populateRoundFilterSelect() {
  const sel = document.getElementById('sw-round-filter');
  if (!sel) return;
  const rounds = new Set([sw.round]);
  sw.laps.forEach(l => rounds.add(Number(l.round || 1)));
  const sorted = Array.from(rounds).sort((a, b) => a - b);
  sel.innerHTML =
    `<option value="all">Todas las rondas</option>` +
    sorted.map(r => `<option value="${r}">Solo Ronda ${r}</option>`).join('');
  if (sw.roundFilter === 'all' || sorted.includes(Number(sw.roundFilter))) {
    sel.value = String(sw.roundFilter);
  } else {
    sw.roundFilter = 'all';
    sel.value = 'all';
  }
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
  const modeSel = document.getElementById('sw-view-mode');
  const autoChk = document.getElementById('chk-sw-auto-reset');

  if (toggleBtn) {
    toggleBtn.textContent = sw.running ? '⏸ Pausar' : (sw.accumulatedMs > 0 ? '▶ Reanudar' : '▶ Iniciar');
    toggleBtn.classList.toggle('is-running', sw.running);
  }
  if (markBtn) {
    markBtn.classList.toggle('is-ready', sw.running);
    markBtn.textContent = sw.autoResetOnMark
      ? (sw.running ? '🏁 Finalizar pasada' : '▶ Iniciar / Marcar')
      : '🏁 Marcar tiempo';
  }
  if (modeSel) modeSel.value = sw.viewMode;
  if (autoChk) autoChk.checked = sw.autoResetOnMark;

  populateRoundFilterSelect();
  updateSyncButtonLabel();
  updateUndoButtonUI();
}

export function setStopwatchAutoReset(enabled) {
  sw.autoResetOnMark = !!enabled;
  saveSession();
  updateStopwatchButtons();
  updateDisplayNodes();
}

export function setStopwatchViewMode(mode) {
  if (!['capture', 'best', 'sum'].includes(mode)) return;
  sw.viewMode = mode;
  saveSession();
  updateStopwatchButtons();
  renderStopwatchLaps();
}

export function setStopwatchRoundFilter(val) {
  sw.roundFilter = val || 'all';
  saveSession();
  renderStopwatchLaps();
}

export function nextStopwatchRound() {
  sw.round += 1;
  sw.running = false;
  sw.startedAtEpoch = null;
  sw.accumulatedMs = 0;
  sw.lastMarkElapsedMs = 0;
  stopRafLoop();
  releaseWakeLock();
  saveSession();
  updateStopwatchButtons();
  updateDisplayNodes();
  renderStopwatchLaps();
  showToast(`✓ Cambiado a Ronda ${sw.round} (todas las marcas de rondas anteriores siguen guardadas)`);
}

export function prevStopwatchRound() {
  if (sw.round <= 1) return;
  sw.round -= 1;
  sw.running = false;
  sw.startedAtEpoch = null;
  sw.accumulatedMs = 0;
  sw.lastMarkElapsedMs = 0;
  stopRafLoop();
  releaseWakeLock();
  saveSession();
  updateStopwatchButtons();
  updateDisplayNodes();
  renderStopwatchLaps();
  showToast(`Ronda activa: Ronda ${sw.round}`);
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
    showToast(`▶ Ronda ${sw.round} iniciada · presiona Espacio al cruzar la meta`);
    return;
  }

  const nowEpoch = Date.now();
  const totalMs = getStopwatchElapsedMs(nowEpoch);
  const splitMs = Math.max(0, totalMs - sw.lastMarkElapsedMs);

  const roundOrder = sw.laps.filter(l => Number(l.round || 1) === sw.round).length + 1;
  const lap = {
    id: newId(),
    num: sw.laps.length + 1,
    round: sw.round,
    series: sw.round,
    roundOrder,
    totalMs,
    splitMs,
    capturedAtIso: new Date(nowEpoch).toISOString(),
    bib: '',
    penaltySec: 0,
    synced: false
  };

  sw.laps.unshift(lap);

  if (sw.autoResetOnMark) {
    // Modo 1 a 1: guarda la pasada y deja el reloj en 00:00:00.000 listo para el siguiente corredor de la misma ronda
    sw.running = false;
    sw.startedAtEpoch = null;
    sw.accumulatedMs = 0;
    sw.lastMarkElapsedMs = 0;
    stopRafLoop();
    releaseWakeLock();
  } else {
    sw.lastMarkElapsedMs = totalMs;
  }

  saveSession();
  playFeedback('capture');

  const card = document.getElementById('sw-hero-card');
  if (card) {
    card.classList.remove('sw-flash');
    void card.offsetWidth;
    card.classList.add('sw-flash');
  }

  updateStopwatchButtons();
  updateDisplayNodes();
  renderStopwatchLaps();
}

export function resetStopwatchClock() {
  sw.running = false;
  sw.startedAtEpoch = null;
  sw.accumulatedMs = 0;
  sw.lastMarkElapsedMs = 0;
  stopRafLoop();
  releaseWakeLock();
  saveSession();
  updateStopwatchButtons();
  updateDisplayNodes();
  showToast(`Reloj en 00:00:00.000 · Ronda ${sw.round}`);
}

export function clearStopwatchSession() {
  if (!sw.laps.length && sw.accumulatedMs === 0) return;
  if (!confirm('¿Borrar todas las marcas y rondas de la sesión actual del cronómetro?')) return;
  const keepAuto = sw.autoResetOnMark;
  sw = defaultSession();
  sw.autoResetOnMark = keepAuto;
  lastDeleted = null;
  stopRafLoop();
  releaseWakeLock();
  saveSession();
  updateStopwatchButtons();
  updateDisplayNodes();
  renderStopwatchLaps();
  showToast('Sesión del cronómetro limpiada');
}

function refreshAllNameBadgesInPlace() {
  const dups = getDuplicateBibKeys();
  for (const lap of sw.laps) {
    const nameBox = document.querySelector(`[data-sw-name-box="${CSS.escape(lap.id)}"]`);
    if (!nameBox) continue;
    const matched = findRunnerByBib(lap.bib);
    const roundNum = Number(lap.round || 1);
    const isDup = isLapDuplicateInRound(lap, dups);
    nameBox.innerHTML = buildRunnerDisplayHtml(lap.bib, matched, isDup, lap.synced, roundNum);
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
  return sw.autoResetOnMark ? 'Tiempo final' : `+${formatStopwatchMs(lap.splitMs)}`;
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
 * Sincroniza los tiempos del Cronómetro hacia Resultados locales y Google Sheets.
 * En modo Suma total envía la suma de rondas; en los demás modos envía la mejor ronda de cada dorsal.
 */
export async function syncStopwatchToSheets({ onAfterSync } = {}) {
  const scoringMode = sw.viewMode === 'sum' ? 'sum' : 'best';
  const { rows } = computeRoundRankings(sw.laps, state.runners, scoringMode);
  const matchedRows = rows.filter(r => !!r.runner);

  if (!matchedRows.length) {
    showToast('Asigna al menos un dorsal válido de tu base de datos antes de guardar en Resultados', true);
    return;
  }

  const dups = getDuplicateBibKeys();
  if (dups.size > 0) {
    const dupList = Array.from(dups)
      .map(c => {
        const [r, b] = c.split('::');
        return `R${r} #${b}`;
      })
      .join(', ');
    if (!confirm(`Hay dorsales repetidos dentro de una misma ronda (${dupList}). Se tomará el menor tiempo en esa ronda. ¿Continuar?`)) {
      return;
    }
  }

  const entries = [];
  for (const rec of matchedRows) {
    const chosenMs = scoringMode === 'sum' ? rec.sumMs : rec.bestMs;
    const netTime = formatStopwatchMs(chosenMs);
    const arrivalTime = captureIsoToPanamaClock(rec.latestCapturedAt);
    const arrivalTs = rec.latestCapturedAt || new Date().toISOString();
    const penaltySec = rec.totalPenaltySec || 0;

    rec.runner.net_time = netTime;
    rec.runner.penalty_sec = penaltySec;
    rec.runner.arrival_time = arrivalTime;
    rec.runner.arrival_timestamp = arrivalTs;

    state.pendingLocalEdits[rec.runner.bib] = {
      ...state.pendingLocalEdits[rec.runner.bib],
      net_time: netTime,
      penalty_sec: penaltySec,
      arrival_time: arrivalTime,
      arrival_timestamp: arrivalTs,
      expectedVersion: rec.runner.version || 0,
      updatedAt: Date.now()
    };

    entries.push({
      bib: rec.runner.bib,
      net_time: netTime,
      penalty_sec: penaltySec,
      arrival_time: arrivalTime,
      arrival_timestamp: arrivalTs
    });
  }

  persistRunnersAndConfig();
  for (const lap of sw.laps) {
    if (findRunnerByBib(lap.bib)) lap.synced = true;
  }
  saveSession();
  renderStopwatchLaps();
  updateSyncButtonLabel();
  if (onAfterSync) onAfterSync();

  const modeLabel = scoringMode === 'sum' ? 'Suma de rondas' : 'Mejor ronda';

  if (!state.gasUrl) {
    playFeedback('ok');
    showToast(`✓ ${entries.length} corredor(es) guardados en Resultados locales (${modeLabel})`);
    return;
  }

  try {
    const result = await submitOperation(
      'syncStopwatchResults',
      { entries },
      { description: `Sincronizar ${entries.length} tiempos (${modeLabel})` }
    );
    playFeedback('ok');
    if (result && result.queued) {
      showToast(`✓ ${entries.length} tiempo(s) guardados (${modeLabel}) y encolados para Google Sheets`);
    } else {
      showToast(`☁ ${result.updatedCount || entries.length} corredor(es) sincronizados (${modeLabel})`);
    }
  } catch (err) {
    if (err.serverRejected && err.message && err.message.includes('Acción no reconocida')) {
      showToast('Actualiza CodigoAppsScript.gs en tu Google Sheet (Nueva versión) para sincronizar a la nube. Ya están en Resultados locales.', true);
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

  const totalRounds = new Set(sw.laps.map(l => Number(l.round || 1))).size;
  if (countEl) {
    const dbInfo = state.runners.length ? `${state.runners.length} corredores en base` : 'sin base cargada';
    countEl.textContent = sw.laps.length
      ? `${sw.laps.length} pasada${sw.laps.length === 1 ? '' : 's'} · ${totalRounds} ronda${totalRounds === 1 ? '' : 's'} · ${dbInfo}`
      : `Guardado automáticamente · ${dbInfo} · presiona Espacio para iniciar/marcar`;
  }

  if (!sw.laps.length) {
    list.innerHTML = `
      <div class="empty-state" style="padding:32px 16px;">
        <div class="display" style="font-size:22px;">Sin tiempos en esta carrera todavía</div>
        <p>Presiona <strong>Espacio</strong> al salir el corredor y <strong>Espacio</strong> al llegar a la meta.</p>
      </div>
    `;
    return;
  }

  // Vista Ranking agrupado por corredor (Mejor ronda o Suma total de rondas)
  if (sw.viewMode === 'best' || sw.viewMode === 'sum') {
    const { rounds, rows } = computeRoundRankings(sw.laps, state.runners, sw.viewMode);
    const isSum = sw.viewMode === 'sum';

    list.innerHTML = `
      <div class="table-scroll">
        <table class="results-table">
          <thead>
            <tr>
              <th>Pos.</th>
              <th>Dorsal</th>
              <th>Participante</th>
              ${rounds.map(r => `<th>R${r}</th>`).join('')}
              <th>${isSum ? 'Suma Total' : 'Mejor Ronda'}</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map((rec, idx) => {
                const pos = idx + 1;
                const medalClass = pos <= 3 ? ' medal-' + pos : '';
                const name = rec.runner
                  ? fullName(rec.runner) || '(Sin nombre)'
                  : (rec.bib ? '(No encontrado en base)' : '(Sin dorsal)');
                const catTag = rec.runner && rec.runner.age_group
                  ? ` <span style="font-size:11px; color:var(--text-muted);">· ${escapeHtml(rec.runner.age_group)}</span>`
                  : '';
                const finalMs = isSum ? rec.sumMs : rec.bestMs;
                return `
                  <tr>
                    <td class="pos${medalClass}">${pos}</td>
                    <td class="mono">${escapeHtml(rec.bib || '—')}</td>
                    <td>${escapeHtml(name)}${catTag}</td>
                    ${rounds
                      .map(r => {
                        const ms = rec.byRound[r];
                        const pen = rec.penByRound[r] || 0;
                        if (ms === undefined) return `<td class="mono" style="color:var(--text-dim);">—</td>`;
                        const penTag = pen > 0 ? ` <span class="sw-pen-tag">+${pen}s</span>` : '';
                        return `<td class="mono">${formatStopwatchMs(ms)}${penTag}</td>`;
                      })
                      .join('')}
                    <td class="time">${formatStopwatchMs(finalMs)}</td>
                  </tr>
                `;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    `;
    return;
  }

  // Vista Captura (lista editable pasada por pasada)
  const dups = getDuplicateBibKeys();
  const visibleLaps = sw.roundFilter === 'all'
    ? sw.laps
    : sw.laps.filter(l => Number(l.round || 1) === Number(sw.roundFilter));

  if (!visibleLaps.length) {
    list.innerHTML = `
      <div class="empty-state" style="padding:28px 16px;">
        <div class="display" style="font-size:20px;">Sin marcas en Ronda ${escapeHtml(sw.roundFilter)}</div>
        <p>Inicia una pasada con <strong>Espacio</strong> o cambia el filtro a "Todas las rondas".</p>
      </div>
    `;
    return;
  }

  list.innerHTML = visibleLaps
    .map(lap => {
      const roundNum = Number(lap.round || 1);
      const badgeNum = String(lap.num).padStart(2, '0');
      const bibVal = lap.bib || '';
      const penSec = Math.max(0, Number(lap.penaltySec || 0) || 0);
      const effectiveMs = getEffectiveLapMs(lap);
      const matched = findRunnerByBib(bibVal);
      const isDup = isLapDuplicateInRound(lap, dups);
      const safeId = escapeHtml(lap.id);

      return `
        <div class="sw-lap-row ${isDup ? 'sw-lap-dup' : ''}">
          <div class="sw-lap-num">${badgeNum}</div>
          <div class="sw-lap-bib-wrap">
            <span class="sw-series-tag">R${roundNum}</span>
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
              ${buildRunnerDisplayHtml(bibVal, matched, isDup, lap.synced, roundNum)}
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

  const mode = sw.viewMode === 'sum' ? 'sum' : 'best';
  const { rounds, rows } = computeRoundRankings(sw.laps, state.runners, mode);

  const summaryRows = rows.map((rec, idx) => {
    const out = {
      'Posición': idx + 1,
      'Dorsal': rec.bib || '',
      'Nombre': rec.runner ? fullName(rec.runner) : '',
      'Categoría': rec.runner ? (rec.runner.age_group || '') : '',
      'Género': rec.runner ? (rec.runner.gender || '') : '',
      'Equipo': rec.runner ? (rec.runner.team || '') : ''
    };
    for (const r of rounds) {
      out[`Ronda ${r}`] = rec.byRound[r] !== undefined ? formatStopwatchMs(rec.byRound[r]) : '';
    }
    out['Rondas Completadas'] = rec.roundsCount;
    out['Penalidad Total (s)'] = rec.totalPenaltySec;
    out['Mejor Ronda'] = formatStopwatchMs(rec.bestMs);
    out['Suma Total'] = formatStopwatchMs(rec.sumMs);
    return out;
  });

  const detailRows = [...sw.laps].reverse().map((lap, idx) => {
    const matched = findRunnerByBib(lap.bib);
    const penSec = Math.max(0, Number(lap.penaltySec || 0) || 0);
    return {
      '#': idx + 1,
      'Ronda': `Ronda ${Number(lap.round || 1)}`,
      'Dorsal': matched ? matched.bib : (lap.bib || ''),
      'Nombre': matched ? fullName(matched) : '',
      'Categoría': matched ? (matched.age_group || '') : '',
      'Género': matched ? (matched.gender || '') : '',
      'Tiempo Base': formatStopwatchMs(lap.totalMs),
      'Penalidad (s)': penSec,
      'Tiempo Final': formatStopwatchMs(getEffectiveLapMs(lap)),
      'Hora de captura': formatCaptureMeta(lap.capturedAtIso)
    };
  });

  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(summaryRows), 'Resumen_Rondas');
  window.XLSX.utils.book_append_sheet(wb, window.XLSX.utils.json_to_sheet(detailRows), 'Detalle_Pasadas');

  const raceTitle = (state.raceConfig.raceName || 'Cronometro').replace(/[^a-zA-Z0-9_-]/g, '_');
  window.XLSX.writeFile(wb, `Rondas_${raceTitle}_${new Date().toISOString().slice(0, 10)}.xlsx`);
  showToast(`Excel exportado (${rows.length} corredores · ${rounds.length} rondas)`);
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

  const mode = sw.viewMode === 'sum' ? 'sum' : 'best';
  const isSum = mode === 'sum';
  const { rounds, rows } = computeRoundRankings(sw.laps, state.runners, mode);

  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'pt', format: 'letter' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 40;
  let y = 50;

  if (state.appLogoBase64) {
    try {
      const props = doc.getImageProperties(state.appLogoBase64);
      const scale = Math.min(115 / props.width, 44 / props.height, 1);
      const w = props.width * scale;
      const h = props.height * scale;
      doc.addImage(state.appLogoBase64, props.fileType, pageWidth - marginX - w, 34, w, h);
    } catch (_) {}
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(17);
  doc.text(state.raceConfig.raceName || 'Resultados por Rondas', marginX, y);
  y += 18;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(95);
  doc.text(
    `Clasificación por ${isSum ? 'Suma Total de Rondas' : 'Mejor Ronda'} (${rounds.length} ronda${rounds.length === 1 ? '' : 's'}) · Generado: ${new Date().toLocaleString('es-PA')}`,
    marginX,
    y
  );
  y += 22;
  doc.setTextColor(0);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text('Pos.', marginX, y);
  doc.text('Dorsal', marginX + 30, y);
  doc.text('Participante y rondas', marginX + 76, y);
  doc.text(isSum ? 'Suma Total' : 'Mejor Tiempo', pageWidth - marginX, y, { align: 'right' });
  y += 6;
  doc.setDrawColor(190);
  doc.line(marginX, y, pageWidth - marginX, y);
  y += 16;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);

  rows.forEach((rec, idx) => {
    if (y > pageHeight - 48) {
      doc.addPage();
      y = 50;
    }
    const name = rec.runner
      ? fullName(rec.runner) || '(Sin nombre)'
      : (rec.bib ? '(No en base)' : '(Sin dorsal)');
    const roundsLine = rounds
      .filter(r => rec.byRound[r] !== undefined)
      .map(r => {
        const pen = rec.penByRound[r] || 0;
        return `R${r}: ${formatStopwatchMs(rec.byRound[r])}${pen > 0 ? ` (+${pen}s)` : ''}`;
      })
      .join('  |  ');

    doc.setFont('helvetica', 'bold');
    doc.text(`${idx + 1}°`, marginX, y);
    doc.setFont('helvetica', 'normal');
    doc.text(rec.bib ? `#${rec.bib}` : '—', marginX + 30, y);
    doc.text(name.slice(0, 48), marginX + 76, y);
    doc.setFont('helvetica', 'bold');
    doc.text(formatStopwatchMs(isSum ? rec.sumMs : rec.bestMs), pageWidth - marginX, y, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    y += 13;

    if (roundsLine) {
      doc.setFontSize(8.5);
      doc.setTextColor(100);
      doc.text(roundsLine.slice(0, 92), marginX + 76, y);
      doc.setTextColor(0);
      doc.setFontSize(10);
      y += 14;
    } else {
      y += 6;
    }
  });

  const raceTitle = (state.raceConfig.raceName || 'Cronometro').replace(/[^a-zA-Z0-9_-]/g, '_');
  doc.save(`Rondas_Ranking_${raceTitle}_${new Date().toISOString().slice(0, 10)}.pdf`);
  showToast('PDF de rondas descargado');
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
