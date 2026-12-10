import { state } from '../state.js';
import { escapeHtml, fullName, newId } from '../utils.js';
import { showToast } from './toast.js';
import { playFeedback } from './sound.js';

const STOPWATCH_STORAGE_KEY = 'chip_stopwatch_session_v1';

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
  return lap;
}

function loadSession() {
  if (typeof localStorage === 'undefined') {
    return defaultSession();
  }
  try {
    const raw = localStorage.getItem(STOPWATCH_STORAGE_KEY);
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

let sw = loadSession();
let rafId = null;

function saveSession() {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STOPWATCH_STORAGE_KEY, JSON.stringify(sw));
  } catch (_) {}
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

export function getStopwatchElapsedMs(nowEpoch = Date.now()) {
  if (sw.running && sw.startedAtEpoch !== null) {
    return sw.accumulatedMs + Math.max(0, nowEpoch - sw.startedAtEpoch);
  }
  return sw.accumulatedMs;
}

export function findRunnerByBib(rawBib, runnersList = state.runners) {
  const clean = String(rawBib || '').trim();
  if (!clean) return null;

  const exact = runnersList.find(r => String(r.bib || '').trim() === clean);
  if (exact) return exact;

  // Coincidencia numérica ignorando ceros a la izquierda (ej: "15" ↔ "015")
  if (/^\d+$/.test(clean)) {
    const asNum = String(parseInt(clean, 10));
    const numMatch = runnersList.find(r => {
      const rb = String(r.bib || '').trim();
      return /^\d+$/.test(rb) && String(parseInt(rb, 10)) === asNum;
    });
    if (numMatch) return numMatch;
  }

  // Si escribió "15 - algo", probar el primer token
  const firstToken = clean.split(/[\s\-·,]+/)[0];
  if (firstToken && firstToken !== clean) {
    return findRunnerByBib(firstToken, runnersList);
  }

  return null;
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

function buildRunnerDisplayHtml(bibValue, matched) {
  const clean = String(bibValue || '').trim();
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
    `;
  }
  if (!state.runners.length) {
    return `<span class="sw-name-warn">Dorsal #${escapeHtml(clean)} · base de datos aún no cargada</span>`;
  }
  return `<span class="sw-name-warn">Dorsal #${escapeHtml(clean)} no encontrado en la base</span>`;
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
}

export function toggleStopwatch() {
  if (sw.running) {
    sw.accumulatedMs = getStopwatchElapsedMs();
    sw.startedAtEpoch = null;
    sw.running = false;
    stopRafLoop();
    playFeedback('capture');
  } else {
    sw.startedAtEpoch = Date.now();
    sw.running = true;
    startRafLoop();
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
    bib: ''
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
  stopRafLoop();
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

export function updateStopwatchLapBib(lapId, newBib) {
  const lap = sw.laps.find(l => l.id === lapId);
  if (!lap) return;
  lap.bib = newBib;
  saveSession();

  const nameBox = document.querySelector(`[data-sw-name-box="${CSS.escape(lapId)}"]`);
  if (nameBox) {
    const matched = findRunnerByBib(newBib);
    nameBox.innerHTML = buildRunnerDisplayHtml(newBib, matched);
  }
}

export function deleteStopwatchLap(lapId) {
  sw.laps = sw.laps.filter(l => l.id !== lapId);
  saveSession();
  updateDisplayNodes();
  renderStopwatchLaps();
}

export function renderStopwatchLaps() {
  const list = document.getElementById('sw-laps-list');
  const countEl = document.getElementById('sw-session-count');
  if (!list) return;

  // No reconstruir el DOM si el usuario está escribiendo un dorsal dentro de la lista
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

  const multipleSeries = new Set(sw.laps.map(l => l.series)).size > 1;
  const ordered = sw.sortByRanking
    ? [...sw.laps].sort((a, b) => a.totalMs - b.totalMs)
    : sw.laps;

  list.innerHTML = ordered
    .map((lap, idx) => {
      const badgeNum = sw.sortByRanking
        ? `${idx + 1}°`
        : String(lap.num).padStart(2, '0');
      const bibVal = lap.bib || '';
      const matched = findRunnerByBib(bibVal);
      const safeId = escapeHtml(lap.id);
      const seriesTag = multipleSeries
        ? `<span class="sw-series-tag">S${String(lap.series).padStart(2, '0')}</span>`
        : '';

      return `
        <div class="sw-lap-row">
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
              ${buildRunnerDisplayHtml(bibVal, matched)}
            </div>
            <div class="sw-lap-meta">
              <span>${escapeHtml(formatCaptureMeta(lap.capturedAtIso))}</span>
            </div>
          </div>
          <div class="sw-lap-times">
            <div class="sw-lap-total mono">${formatStopwatchMs(lap.totalMs)}</div>
            <div class="sw-lap-split mono">+${formatStopwatchMs(lap.splitMs)}</div>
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
  const byRanking = [...sw.laps].sort((a, b) => a.totalMs - b.totalMs);

  const mapRow = (lap, idx, isRanking) => {
    const matched = findRunnerByBib(lap.bib);
    return {
      [isRanking ? 'Posición' : '#']: idx + 1,
      'Serie': `Serie ${String(lap.series).padStart(2, '0')}`,
      'Dorsal': matched ? matched.bib : (lap.bib || ''),
      'Nombre': matched ? fullName(matched) : '',
      'Heat / Prueba': matched ? (matched.item || '') : '',
      'Categoría': matched ? (matched.age_group || '') : '',
      'Género': matched ? (matched.gender || '') : '',
      'Equipo': matched ? (matched.team || '') : '',
      'Tiempo Total': formatStopwatchMs(lap.totalMs),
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

  const ranked = [...sw.laps].sort((a, b) => a.totalMs - b.totalMs);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10.5);

  ranked.forEach((lap, idx) => {
    if (y > pageHeight - 44) {
      doc.addPage();
      y = 52;
    }
    const matched = findRunnerByBib(lap.bib);
    const bibCol = matched ? `#${matched.bib}` : (lap.bib ? `#${lap.bib}` : '—');
    const nameCol = matched
      ? `${fullName(matched) || '(Sin nombre)'}${matched.age_group ? ' · ' + matched.age_group : ''}`
      : (lap.bib ? '(No encontrado en base)' : `Marca ${String(lap.num).padStart(2, '0')}`);

    doc.setFont('helvetica', 'bold');
    doc.text(`${idx + 1}°`, marginX, y);
    doc.setFont('helvetica', 'normal');
    doc.text(bibCol, marginX + 34, y);
    doc.text(nameCol.slice(0, 52), marginX + 86, y);
    doc.setFont('helvetica', 'bold');
    doc.text(formatStopwatchMs(lap.totalMs), pageWidth - marginX, y, { align: 'right' });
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
  if (sw.running) startRafLoop();
}
