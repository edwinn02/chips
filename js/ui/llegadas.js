import { MAX_RENDER_UNFILTERED, MAX_QUICK_LOG_ITEMS, MIN_ARRIVAL_ELAPSED_MS } from '../config.js';
import {
  state,
  persistRunnersAndConfig,
  persistOfflineQueue,
  countQueuedVersionBumps
} from '../state.js';
import { escapeHtml, fullName, cssSafe, toBool, newId, matchesRunnerSearch, isNoRetirado } from '../utils.js';
import {
  sanitizeTime,
  timeStrToMs,
  nowTimeStr,
  officialTimestamp,
  getElapsedMs,
  msToClock
} from '../timing.js';
import { gasPost, enqueueSubmit, submitOperation } from '../api.js';
import { showToast, updateOfflineBadge } from './toast.js';
import { getUniqueHeats } from './configView.js';
import { playFeedback } from './sound.js';

export function renderLiveHeatsPanel() {
  const wrap = document.getElementById('live-heats-wrap');
  const startAllBtn = document.getElementById('btn-start-all-heats');
  if (!wrap) return;

  const heats = getUniqueHeats();
  const heatTimes = state.raceConfig.heatStartTimes || {};

  if (!heats.length) {
    if (startAllBtn) startAllBtn.style.display = 'none';
    wrap.innerHTML = `<p class="search-hint">Agrega corredores o importa el Excel para activar los botones de salida por heat/pareja.</p>`;
    return;
  }

  if (startAllBtn) {
    startAllBtn.style.display = heats.length >= 2 ? 'inline-flex' : 'none';
  }

  wrap.innerHTML = `<div class="heat-live-grid">${heats
    .map(heat => {
      const members = state.runners.filter(r => r.item === heat);
      const finishedCount = members.filter(r => !!r.arrival_time).length;
      const startTime = heatTimes[heat] || '';
      const safeHeat = escapeHtml(heat);
      const isRunning = !!startTime;

      return `
        <div class="heat-live-card ${isRunning ? 'running' : ''}">
          <div class="heat-live-top">
            <span class="heat-live-title">${safeHeat}</span>
            <span class="heat-live-meta">${finishedCount}/${members.length} en meta</span>
          </div>
          <div class="heat-stopwatch ${isRunning ? '' : 'idle'}" data-live-heat="${safeHeat}">
            ${isRunning ? '00:00:00.0' : 'Sin iniciar'}
          </div>
          <div class="heat-live-meta mono">
            ${isRunning ? `Salida: ${escapeHtml(startTime)}` : 'Esperando señal de salida'}
          </div>
          <div class="heat-live-actions">
            ${
              !isRunning
                ? `<button class="btn btn-sm btn-primary" data-action="start-heat-now" data-heat="${safeHeat}">▶ Dar salida ahora</button>`
                : `<button class="btn btn-sm btn-ghost" data-action="restart-heat" data-heat="${safeHeat}">↺ Reiniciar</button>`
            }
          </div>
        </div>
      `;
    })
    .join('')}</div>`;

  tickLiveStopwatches();
}

export function tickLiveStopwatches() {
  const nodes = document.querySelectorAll('[data-live-heat]');
  if (!nodes.length) return;
  const nowStr = nowTimeStr(state.serverClockOffsetMs, true);
  const nowMs = timeStrToMs(nowStr);
  if (nowMs === null) return;
  const heatTimes = state.raceConfig.heatStartTimes || {};

  nodes.forEach(node => {
    const heat = node.dataset.liveHeat;
    const startStr = heatTimes[heat];
    if (!startStr) {
      node.textContent = 'Sin iniciar';
      return;
    }
    const startMs = timeStrToMs(startStr);
    if (startMs === null) return;
    let diff = nowMs - startMs;
    if (diff < 0) diff += 24 * 3600 * 1000;
    // Mostrar con décimas en vivo (HH:MM:SS.d) para lectura limpia en movimiento
    const full = msToClock(diff, true);
    node.textContent = full.slice(0, -1);
  });
}

export async function startHeatNow(heat, { onAfterUpdate } = {}) {
  if (!heat) return;
  const startStr = nowTimeStr(state.serverClockOffsetMs, true);
  playFeedback('start');

  const heatStartTimes = { ...(state.raceConfig.heatStartTimes || {}), [heat]: startStr };
  state.raceConfig = { ...state.raceConfig, heatStartTimes };
  persistRunnersAndConfig();
  renderLiveHeatsPanel();
  if (onAfterUpdate) onAfterUpdate();

  showToast(`▶ Salida registrada para ${heat}: ${startStr}`);
  await submitOperation(
    'setConfig',
    {
      raceName: state.raceConfig.raceName || '',
      raceDate: state.raceConfig.raceDate || '',
      heatStartTimes
    },
    { description: `Salida de ${heat}` }
  );
}

export async function startAllHeatsNow({ onAfterUpdate } = {}) {
  const heats = getUniqueHeats();
  if (!heats.length) return;
  const currentMap = state.raceConfig.heatStartTimes || {};
  const alreadyStarted = heats.filter(h => !!currentMap[h]);
  if (alreadyStarted.length && !confirm(`Ya hay ${alreadyStarted.length} heat(s) iniciado(s). ¿Fijar la misma hora de salida AHORA para todos los heats?`)) {
    return;
  }

  const startStr = nowTimeStr(state.serverClockOffsetMs, true);
  playFeedback('start');

  const heatStartTimes = { ...currentMap };
  heats.forEach(h => { heatStartTimes[h] = startStr; });

  state.raceConfig = { ...state.raceConfig, heatStartTimes };
  persistRunnersAndConfig();
  renderLiveHeatsPanel();
  if (onAfterUpdate) onAfterUpdate();

  showToast(`▶ Salida simultánea registrada (${heats.length} heats): ${startStr}`);
  await submitOperation(
    'setConfig',
    {
      raceName: state.raceConfig.raceName || '',
      raceDate: state.raceConfig.raceDate || '',
      heatStartTimes
    },
    { description: 'Salida simultánea de heats' }
  );
}

export async function clearHeatStart(heat, { onAfterUpdate } = {}) {
  if (!confirm(`¿Reiniciar la hora de salida del heat "${heat}"?`)) return;
  const heatStartTimes = { ...(state.raceConfig.heatStartTimes || {}) };
  delete heatStartTimes[heat];
  state.raceConfig = { ...state.raceConfig, heatStartTimes };
  persistRunnersAndConfig();
  renderLiveHeatsPanel();
  if (onAfterUpdate) onAfterUpdate();

  showToast(`Hora de salida reiniciada para ${heat}`);
  await submitOperation(
    'setConfig',
    {
      raceName: state.raceConfig.raceName || '',
      raceDate: state.raceConfig.raceDate || '',
      heatStartTimes
    },
    { description: `Reinicio de salida ${heat}` }
  );
}

export function renderArrivalList() {
  const list = document.getElementById('arrival-list');
  if (!list) return;

  if (!state.gasUrl && !state.runners.length) {
    list.innerHTML = `<div class="empty-state"><div class="display">Conecta la base de datos</div><p>Ve a Configuración y pega la URL de tu Google Apps Script (o agrega corredores manualmente).</p></div>`;
    return;
  }
  if (!state.runners.length) {
    list.innerHTML = `<div class="empty-state"><div class="display">No hay corredores cargados</div><p>Importa el Excel desde Configuración o crea corredores desde Entrega.</p></div>`;
    return;
  }

  let filtered = [...state.runners];
  if (state.arrivalFilter === 'pending') filtered = filtered.filter(r => !r.arrival_time);
  if (state.arrivalFilter === 'done') {
    filtered = filtered.filter(r => !!r.arrival_time);
    filtered.sort((a, b) =>
      (a.arrival_timestamp || a.arrival_time || '').localeCompare(b.arrival_timestamp || b.arrival_time || '')
    );
  }
  if (state.arrivalQuery.length >= 1) {
    filtered = filtered.filter(r => matchesRunnerSearch(r, state.arrivalQuery));
  }

  if (state.arrivalQuery.length >= 1 && !filtered.length) {
    list.innerHTML = `<div class="empty-state"><div class="display">Sin resultados</div><p>Ningún corredor coincide con "${escapeHtml(state.arrivalQuery)}".</p></div>`;
    return;
  }

  let toRender = filtered;
  let truncated = false;
  if (state.arrivalQuery.length === 0 && state.arrivalFilter === 'all' && filtered.length > MAX_RENDER_UNFILTERED) {
    toRender = filtered.slice(0, MAX_RENDER_UNFILTERED);
    truncated = true;
  }

  const heatTimes = state.raceConfig.heatStartTimes || {};

  list.innerHTML =
    toRender
      .map((r, index) => {
        const elapsedMs = getElapsedMs(r, heatTimes);
        const heatStart = heatTimes[r.item];
        const safeBib = escapeHtml(r.bib);
        const safeId = cssSafe(r.bib);

        let statusLine;
        if (r.arrival_time && elapsedMs !== null) {
          if (elapsedMs < 0) {
            statusLine = `Llegó a las <span class="mono">${escapeHtml(r.arrival_time)}</span> · <span class="elapsed-tag" style="color:var(--red);">⚠ Hora de llegada anterior a la salida</span>`;
          } else {
            statusLine = `Llegó a las <span class="mono">${escapeHtml(r.arrival_time)}</span> · tiempo neto <span class="elapsed-tag">${msToClock(elapsedMs, true)}</span>`;
          }
        } else if (r.arrival_time && !heatStart) {
          statusLine = `Llegó a las <span class="mono">${escapeHtml(r.arrival_time)}</span> · falta iniciar o configurar la salida del heat ${escapeHtml(r.item || '(sin heat)')}`;
        } else {
          statusLine = 'Sin registrar llegada';
        }

        const editOpen = !!state.arrivalEditOpen[r.bib];
        const rankBadge =
          r.arrival_time && state.arrivalFilter === 'done'
            ? `<span class="mono" style="font-weight:700; color:var(--green); margin-right:6px;">#${index + 1}</span>`
            : '';
        const metaInfo = [r.item ? 'Heat ' + r.item : 'Sin heat', r.age_group, r.gender]
          .filter(Boolean)
          .join(' · ');

        return `
          <div class="runner-row">
            <div class="bib-badge mono" style="--badge-color:${r.arrival_time ? 'var(--green)' : 'var(--text-dim)'}">${safeBib}</div>
            <div class="runner-info">
              <div class="name">${rankBadge}${escapeHtml(fullName(r) || '(sin nombre)')}</div>
              <div class="meta">${escapeHtml(metaInfo)}</div>
              <div class="meta">${statusLine}</div>
              ${
                editOpen
                  ? `
                <div class="arrival-time-box">
                  <input type="text" class="time-text-input" id="arrival-edit-${safeId}" value="${escapeHtml(r.arrival_time || '')}" placeholder="HH:MM:SS.cc" autocomplete="off">
                  <button class="btn btn-sm btn-primary" data-action="save-arrival-manual" data-bib="${safeBib}">Guardar</button>
                  <button class="btn btn-sm btn-ghost" data-action="toggle-arrival-edit" data-bib="${safeBib}">Cancelar</button>
                </div>
              `
                  : ''
              }
            </div>
            <div class="runner-actions">
              ${!r.arrival_time ? `<button class="btn btn-sm btn-green" data-action="register-arrival-now" data-bib="${safeBib}">Registrar llegada ahora</button>` : ''}
              <button class="btn btn-sm btn-ghost" data-action="toggle-arrival-edit" data-bib="${safeBib}">${editOpen ? 'Cerrar' : r.arrival_time ? 'Editar hora' : 'Hora manual'}</button>
              ${r.arrival_time ? `<button class="btn btn-sm btn-red" data-action="clear-arrival" data-bib="${safeBib}">Borrar</button>` : ''}
            </div>
          </div>
        `;
      })
      .join('') +
    (truncated
      ? `<div class="search-hint" style="text-align:center; padding:10px;">Mostrando ${MAX_RENDER_UNFILTERED} de ${filtered.length} · usa el buscador o los filtros para acotar</div>`
      : '');
}

export function renderQuickLog() {
  const list = document.getElementById('quick-log-list');
  const badge = document.getElementById('quick-count-badge');
  if (!list) return;
  if (badge) badge.textContent = `${state.arrivalLog.length} registros`;

  if (!state.arrivalLog.length) {
    list.innerHTML = `<p class="search-hint">Aún no hay registros en el historial.</p>`;
    return;
  }

  list.innerHTML = state.arrivalLog
    .slice(0, 50)
    .map(entry => {
      const safeEntryId = escapeHtml(entry.id);
      const bibStr = String(entry.bib || '').trim();
      const safeBib = escapeHtml(bibStr || '—');
      const safeTime = escapeHtml(entry.time || '');

      if (!bibStr) {
        return `
          <div class="quick-log-row unassigned">
            <span class="qicon">⏱</span>
            <span class="qtime">${safeTime}</span>
            <span class="qbib mono">S/N</span>
            <span class="qname">Tiempo capturado · pendiente asignar dorsal</span>
            <button class="btn btn-sm btn-primary" data-action="open-quick-modal" data-entry-id="${safeEntryId}">Asignar dorsal</button>
          </div>
        `;
      }

      if (entry.pending) {
        const r = state.runners.find(x => x.bib === bibStr);
        return `
          <div class="quick-log-row pending">
            <span class="qicon">…</span>
            <span class="qtime">${safeTime}</span>
            <span class="qbib mono">${safeBib}</span>
            <span class="qname">${escapeHtml(r ? fullName(r) : 'guardando…')}</span>
            <button class="btn btn-sm btn-ghost" data-action="open-quick-modal" data-entry-id="${safeEntryId}">Corregir</button>
          </div>
        `;
      }
      if (entry.error) {
        return `
          <div class="quick-log-row miss">
            <span class="qicon">✕</span>
            <span class="qtime">${safeTime}</span>
            <span class="qbib mono">${safeBib}</span>
            <span class="qname">no se pudo guardar, reintenta</span>
            <button class="btn btn-sm btn-ghost" data-action="open-quick-modal" data-entry-id="${safeEntryId}">Editar</button>
          </div>
        `;
      }

      const matched = toBool(entry.matched);
      const wasOfficial = toBool(entry.was_official);
      const r = state.runners.find(x => x.bib === bibStr);
      const name = r ? fullName(r) : entry.runnerName || '';

      let cls, icon, note;
      if (!matched) {
        cls = 'miss';
        icon = '⚠';
        note = 'no encontrado';
      } else if (wasOfficial) {
        cls = 'ok';
        icon = '✓';
        note = 'registrado';
      } else {
        cls = 'dup';
        icon = '↻';
        note = 'ya tenía llegada, solo historial';
      }

      return `
        <div class="quick-log-row ${cls}">
          <span class="qicon">${icon}</span>
          <span class="qtime">${safeTime}</span>
          <span class="qbib mono">${safeBib}</span>
          <span class="qname">${escapeHtml(name || note)}</span>
          <button class="btn btn-sm btn-ghost" data-action="open-quick-modal" data-entry-id="${safeEntryId}">Corregir</button>
        </div>
      `;
    })
    .join('');
}

export async function saveArrivalValue(bib, timeStr, { onAfterUpdate } = {}) {
  const r = state.runners.find(x => x.bib === String(bib));
  if (!r) return false;

  const cleanTime = timeStr ? sanitizeTime(timeStr) : '';
  if (timeStr && timeStrToMs(cleanTime) === null) {
    showToast('Formato de hora inválido. Usa HH:MM:SS o HH:MM:SS.cc', true);
    return false;
  }

  const prevArrivalTime = r.arrival_time;
  const prevArrivalTs = r.arrival_timestamp;

  if (cleanTime && (state.raceConfig.heatStartTimes || {})[r.item]) {
    const elapsedMs = getElapsedMs({ ...r, arrival_time: cleanTime }, state.raceConfig.heatStartTimes);
    if (elapsedMs !== null && elapsedMs >= 0 && elapsedMs < MIN_ARRIVAL_ELAPSED_MS) {
      r.arrival_time = prevArrivalTime;
      r.arrival_timestamp = prevArrivalTs;
      playFeedback('error');
      showToast('Alerta: la llegada produce un tiempo menor de 3 segundos. Verifica dorsal, heat y hora.', true);
      return false;
    }
  }

  const arrTs = cleanTime ? officialTimestamp(state.serverClockOffsetMs) : '';
  r.arrival_time = cleanTime;
  r.arrival_timestamp = arrTs;

  state.pendingLocalEdits[r.bib] = {
    ...state.pendingLocalEdits[r.bib],
    arrival_time: r.arrival_time,
    arrival_timestamp: arrTs,
    expectedVersion: r.version || 0,
    updatedAt: Date.now()
  };

  persistRunnersAndConfig();
  if (cleanTime) playFeedback('ok');
  if (onAfterUpdate) onAfterUpdate();

  if (!state.gasUrl) {
    showToast(cleanTime ? `${fullName(r) || 'Dorsal ' + r.bib}: llegada local ${cleanTime}` : `${fullName(r) || 'Dorsal ' + r.bib}: llegada borrada`);
    return true;
  }

  try {
    await submitOperation(
      'updateArrival',
      () => ({
        bib: r.bib,
        arrival_time: cleanTime,
        arrival_timestamp: arrTs,
        expectedVersion: (r.version || 0) + countQueuedVersionBumps(r.bib)
      }),
      {
        description: cleanTime ? 'Registro de llegada' : 'Eliminación de llegada',
        onSuccess: arrivalResult => {
          if (arrivalResult && arrivalResult.version) {
            r.version = arrivalResult.version;
            if (state.pendingLocalEdits[r.bib] && state.pendingLocalEdits[r.bib].expectedVersion < r.version) {
              delete state.pendingLocalEdits[r.bib];
            }
            persistRunnersAndConfig();
          }
        }
      }
    );
    showToast(cleanTime ? `${fullName(r) || 'Dorsal ' + r.bib}: llegada registrada ${cleanTime}` : `${fullName(r) || 'Dorsal ' + r.bib}: llegada borrada`);
    return true;
  } catch (err) {
    console.error('Error al guardar llegada:', err);
    return false;
  }
}

export async function registerArrivalNow(bib, callbacks) {
  return saveArrivalValue(bib, nowTimeStr(state.serverClockOffsetMs, true), callbacks);
}

export function toggleArrivalEdit(bib) {
  state.arrivalEditOpen[bib] = !state.arrivalEditOpen[bib];
  renderArrivalList();
}

export async function saveArrivalManual(bib, callbacks) {
  const input = document.getElementById('arrival-edit-' + cssSafe(bib));
  if (!input || !input.value.trim()) {
    showToast('Ingresa una hora válida (ej: 07:15:32.45)', true);
    return;
  }
  const saved = await saveArrivalValue(bib, input.value.trim(), callbacks);
  if (saved) {
    state.arrivalEditOpen[bib] = false;
    renderArrivalList();
  }
}

export async function clearArrival(bib, callbacks) {
  return saveArrivalValue(bib, '', callbacks);
}

/**
 * Captura instantánea de marca de tiempo sin dorsal (para llegadas pegadas en meta).
 */
export function captureBlankTimestamp({ onAfterUpdate } = {}) {
  const time = nowTimeStr(state.serverClockOffsetMs, true);
  const arrivalTs = officialTimestamp(state.serverClockOffsetMs);
  const operationId = newId();
  const entryId = 'cap-' + newId();

  playFeedback('capture');

  const entry = {
    id: entryId,
    serverId: entryId,
    bib: '',
    time,
    recorded_at: arrivalTs,
    matched: false,
    was_official: false,
    pending: false
  };
  state.arrivalLog.unshift(entry);
  state.arrivalLog = state.arrivalLog.slice(0, MAX_QUICK_LOG_ITEMS);
  renderQuickLog();
  showToast(`⏱ Tiempo capturado: ${time} — asigna el dorsal abajo`);
  if (onAfterUpdate) onAfterUpdate();

  if (!state.gasUrl) return;

  enqueueSubmit(async () => {
    try {
      const result = await gasPost({
        action: 'quickArrival',
        bib: '',
        time,
        arrival_timestamp: arrivalTs,
        logId: entryId,
        operationId
      });
      const e = state.arrivalLog.find(x => x.id === entryId);
      if (e && result.id) e.serverId = result.id;
    } catch (_) {
      state.offlineQueue.push({
        operationId,
        action: 'quickArrival',
        payload: { bib: '', time, arrival_timestamp: arrivalTs, logId: entryId },
        description: `Marca sin dorsal ${time}`,
        createdAt: arrivalTs,
        deviceId: state.deviceId,
        entryId,
        attempts: 0
      });
      persistOfflineQueue();
      updateOfflineBadge();
    }
  });
}

export function quickRegisterArrival({ onAfterUpdate } = {}) {
  const input = document.getElementById('quick-bib-input');
  if (!input) return;
  const bib = input.value.trim();
  if (!bib) return;

  const time = nowTimeStr(state.serverClockOffsetMs, true);
  const arrivalTs = officialTimestamp(state.serverClockOffsetMs);
  const operationId = newId();
  const entryId = 'q-' + newId();

  // Limpiar y devolver el foco de inmediato para seguir capturando dorsales sin demora
  input.value = '';
  input.focus();
  playFeedback('capture');

  const entry = {
    id: entryId,
    serverId: entryId,
    bib,
    time,
    recorded_at: arrivalTs,
    pending: !!state.gasUrl
  };
  state.arrivalLog.unshift(entry);
  state.arrivalLog = state.arrivalLog.slice(0, MAX_QUICK_LOG_ITEMS);

  const localRunner = state.runners.find(x => x.bib === bib);
  const setOptimistic = !!localRunner && !localRunner.arrival_time;
  if (setOptimistic) {
    localRunner.arrival_time = time;
    localRunner.arrival_timestamp = arrivalTs;
    state.pendingLocalEdits[bib] = {
      ...state.pendingLocalEdits[bib],
      arrival_time: time,
      arrival_timestamp: arrivalTs,
      expectedVersion: localRunner.version || 0,
      updatedAt: Date.now()
    };
    persistRunnersAndConfig();
  }

  if (localRunner && isNoRetirado(localRunner)) {
    showToast(`Aviso: Dorsal ${bib} (${fullName(localRunner)}) figura como NO RETIRADO, pero se registró su tiempo ${time}.`, true);
  }

  if (!state.gasUrl) {
    entry.pending = false;
    entry.matched = !!localRunner;
    entry.was_official = setOptimistic;
    entry.runnerName = localRunner ? fullName(localRunner) : '';
    renderQuickLog();
    if (onAfterUpdate) onAfterUpdate();
    return;
  }

  renderQuickLog();
  if (onAfterUpdate) onAfterUpdate();

  enqueueSubmit(async () => {
    try {
      const result = await gasPost({
        action: 'quickArrival',
        bib,
        time,
        arrival_timestamp: arrivalTs,
        logId: entryId,
        operationId
      });

      const e = state.arrivalLog.find(x => x.id === entryId);
      if (e) {
        e.pending = false;
        e.serverId = result.id || entryId;
        e.matched = result.matched;
        e.was_official = result.wasOfficial;
        e.existingTime = result.existingTime;
        e.runnerName = result.runnerName;
      }

      const r = state.runners.find(x => x.bib === bib);
      if (r && result.wasOfficial) {
        r.arrival_time = time;
        r.arrival_timestamp = arrivalTs;
        if (result.version) {
          r.version = result.version;
          if (state.pendingLocalEdits[bib] && state.pendingLocalEdits[bib].expectedVersion < r.version) {
            delete state.pendingLocalEdits[bib];
          }
        }
        persistRunnersAndConfig();
      } else if (r && setOptimistic && !result.wasOfficial && result.existingTime) {
        r.arrival_time = result.existingTime;
        delete state.pendingLocalEdits[bib];
        persistRunnersAndConfig();
      }

      if (!result.matched) {
        playFeedback('error');
        showToast(`⚠ Dorsal ${bib} no encontrado. Se guardó en el historial para revisar.`, true);
      } else if (result.wasOfficial) {
        showToast(`✓ ${result.runnerName || 'Dorsal ' + bib}: llegada registrada ${time}`);
      } else {
        showToast(
          `Dorsal ${bib} ya tenía llegada a las ${result.existingTime} — se guardó en el historial pero no se modificó el resultado.`,
          true
        );
      }

      renderQuickLog();
      renderLiveHeatsPanel();
      if (onAfterUpdate) onAfterUpdate();
    } catch (err) {
      if (err.serverRejected && !(err.message || '').toLowerCase().includes('candado')) {
        const e = state.arrivalLog.find(x => x.id === entryId);
        if (e) {
          e.pending = false;
          e.error = true;
        }
        showToast(`No se pudo registrar dorsal ${bib}: ${err.message}`, true);
        renderQuickLog();
        return;
      }

      state.offlineQueue.push({
        operationId,
        action: 'quickArrival',
        payload: { bib, time, arrival_timestamp: arrivalTs, logId: entryId },
        description: `Llegada rápida ${bib}`,
        createdAt: arrivalTs,
        deviceId: state.deviceId,
        entryId,
        attempts: 0
      });
      persistOfflineQueue();
      updateOfflineBadge();

      const e = state.arrivalLog.find(x => x.id === entryId);
      if (e) {
        e.pending = false;
        e.matched = !!localRunner;
        e.was_official = setOptimistic || !localRunner;
        e.runnerName = localRunner ? fullName(localRunner) : 'Offline (Dorsal no local)';
      }

      showToast(`Desconectado: Dorsal ${bib} guardado localmente a las ${time}. Se subirá automáticamente cuando haya red.`);
      renderQuickLog();
      if (onAfterUpdate) onAfterUpdate();
    }
  });
}
