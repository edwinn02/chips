import { MAX_RENDER_UNFILTERED, MAX_QUICK_LOG_ITEMS } from '../config.js';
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
  getCheckpointElapsedMs,
  getCheckpointVerificationStatus,
  msToClock
} from '../timing.js';
import { gasPost, enqueueSubmit, submitOperation } from '../api.js';
import { showToast, updateOfflineBadge } from './toast.js';
import { playFeedback } from './sound.js';
import { findLocalRunnerByBib } from './llegadas.js';

const MIN_CP_GAP_MS = 8000;

export function getCheckpointLabel() {
  return (state.raceConfig && state.raceConfig.checkpointName) || 'Punto de Control';
}

export function renderCheckpointStats() {
  const total = state.runners.length;
  let passed = 0;
  let inRoute = 0;
  let missingCp = 0;

  for (const r of state.runners) {
    const status = getCheckpointVerificationStatus(r);
    const hasFinish = !!(r.arrival_time || r.net_time || (Array.isArray(r.laps) && r.laps.length));
    if (status === 'verified') {
      passed++;
      if (!hasFinish) inRoute++;
    } else if (status === 'missing_cp') {
      missingCp++;
    }
  }

  const pending = Math.max(0, total - passed);
  const pct = total ? Math.round((passed / total) * 100) + '% del total' : '0% del total';

  const setTxt = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = String(val);
  };
  setTxt('cp-stat-passed', passed);
  setTxt('cp-stat-passed-pct', pct);
  setTxt('cp-stat-pending', pending);
  setTxt('cp-stat-in-route', inRoute);
  setTxt('cp-stat-missing', missingCp);

  const nameInput = document.getElementById('cp-name-input');
  if (nameInput && document.activeElement !== nameInput) {
    nameInput.value = getCheckpointLabel();
  }
}

export async function saveCheckpointName({ onAfterUpdate } = {}) {
  const input = document.getElementById('cp-name-input');
  if (!input) return;
  const label = input.value.trim() || 'Punto de Control';
  state.raceConfig = { ...state.raceConfig, checkpointName: label };
  persistRunnersAndConfig();
  if (onAfterUpdate) onAfterUpdate();
  showToast(`Nombre guardado: ${label}`);

  if (state.gasUrl) {
    await submitOperation(
      'setConfig',
      {
        raceName: state.raceConfig.raceName || '',
        raceDate: state.raceConfig.raceDate || '',
        heatStartTimes: state.raceConfig.heatStartTimes || {},
        lapsEnabled: !!state.raceConfig.lapsEnabled,
        checkpointName: label
      },
      { description: 'Nombre del punto de control' }
    );
  }
}

export function renderCheckpointQuickLog() {
  const list = document.getElementById('cp-quick-log-list');
  const badge = document.getElementById('cp-quick-count-badge');
  if (!list) return;
  if (badge) badge.textContent = `${state.checkpointLog.length} registros`;

  if (!state.checkpointLog.length) {
    list.innerHTML = `<p class="search-hint">Aún no hay pasos registrados en el punto de control.</p>`;
    return;
  }

  list.innerHTML = state.checkpointLog
    .slice(0, 50)
    .map(entry => {
      const safeEntryId = escapeHtml(entry.id);
      const bibStr = String(entry.bib || '').trim();
      const safeBib = escapeHtml(bibStr || '—');
      const safeTime = escapeHtml(entry.time || '');
      const lapTag = entry.lapNumber ? `<span class="sw-series-tag">P${entry.lapNumber}</span>` : '';

      if (!bibStr) {
        return `
          <div class="quick-log-row unassigned">
            <span class="qicon mono">--</span>
            <span class="qtime">${safeTime}</span>
            <span class="qbib mono">S/N</span>
            <span class="qname">Paso capturado · pendiente asignar dorsal</span>
            <button type="button" class="btn btn-sm btn-primary" data-action="open-cp-quick-modal" data-entry-id="${safeEntryId}">Asignar dorsal</button>
          </div>
        `;
      }

      if (entry.pending) {
        const r = findLocalRunnerByBib(bibStr);
        return `
          <div class="quick-log-row pending">
            <span class="qicon">…</span>
            <span class="qtime">${safeTime}</span>
            ${lapTag}
            <span class="qbib mono">${safeBib}</span>
            <span class="qname">${escapeHtml(r ? fullName(r) : 'guardando…')}</span>
            <button type="button" class="btn btn-sm btn-ghost" data-action="open-cp-quick-modal" data-entry-id="${safeEntryId}">Corregir</button>
          </div>
        `;
      }

      if (entry.error) {
        return `
          <div class="quick-log-row miss">
            <span class="qicon">×</span>
            <span class="qtime">${safeTime}</span>
            <span class="qbib mono">${safeBib}</span>
            <span class="qname">no se pudo guardar, reintenta</span>
            <button type="button" class="btn btn-sm btn-ghost" data-action="open-cp-quick-modal" data-entry-id="${safeEntryId}">Editar</button>
          </div>
        `;
      }

      const matched = toBool(entry.matched);
      const wasOfficial = toBool(entry.was_official);
      const r = findLocalRunnerByBib(bibStr);
      const name = r ? fullName(r) : entry.runnerName || '';

      let cls, icon, note;
      if (!matched) {
        cls = 'miss';
        icon = '!';
        note = 'no encontrado';
      } else if (wasOfficial) {
        cls = 'ok';
        icon = 'OK';
        note = entry.lapNumber ? `paso ${entry.lapNumber}` : 'verificado';
      } else {
        cls = 'dup';
        icon = 'DUP';
        note = entry.tooSoon ? 'paso muy seguido (<8s), ignorado' : 'ya tenía paso en PC, solo historial';
      }

      return `
        <div class="quick-log-row ${cls}">
          <span class="qicon">${icon}</span>
          <span class="qtime">${safeTime}</span>
          ${lapTag}
          <span class="qbib mono">${safeBib}</span>
          <span class="qname">${escapeHtml(name || note)}</span>
          <button type="button" class="btn btn-sm btn-ghost" data-action="open-cp-quick-modal" data-entry-id="${safeEntryId}">Corregir</button>
        </div>
      `;
    })
    .join('');
}

export function renderCheckpointList() {
  renderCheckpointStats();
  const list = document.getElementById('cp-runner-list');
  if (!list) return;

  if (!state.gasUrl && !state.runners.length) {
    list.innerHTML = `<div class="empty-state"><div class="display">Conecta la base de datos o agrega corredores</div><p>Ve a Configuración para conectar Google Sheets o crea corredores con "+ Nuevo corredor".</p></div>`;
    return;
  }
  if (!state.runners.length) {
    list.innerHTML = `<div class="empty-state"><div class="display">No hay corredores cargados</div><p>Importa el Excel desde Configuración o crea corredores manualmente.</p></div>`;
    return;
  }

  let filtered = [...state.runners];
  if (state.checkpointFilter === 'pending') {
    filtered = filtered.filter(r => !r.checkpoint_time);
  } else if (state.checkpointFilter === 'done') {
    filtered = filtered.filter(r => !!r.checkpoint_time);
    filtered.sort((a, b) =>
      (a.checkpoint_timestamp || a.checkpoint_time || '').localeCompare(
        b.checkpoint_timestamp || b.checkpoint_time || ''
      )
    );
  } else if (state.checkpointFilter === 'in_route') {
    filtered = filtered.filter(r => !!r.checkpoint_time && !r.arrival_time && !r.net_time);
  } else if (state.checkpointFilter === 'missing_cp') {
    filtered = filtered.filter(r => getCheckpointVerificationStatus(r) === 'missing_cp');
  }

  if (state.checkpointQuery.length >= 1) {
    filtered = filtered.filter(r => matchesRunnerSearch(r, state.checkpointQuery));
  }

  if (!filtered.length) {
    const msg = state.checkpointQuery.length >= 1
      ? `Ningún corredor coincide con "${escapeHtml(state.checkpointQuery)}".`
      : 'No hay corredores en este filtro.';
    list.innerHTML = `<div class="empty-state"><div class="display">Sin resultados</div><p>${msg}</p></div>`;
    return;
  }

  let toRender = filtered;
  let truncated = false;
  if (state.checkpointQuery.length === 0 && state.checkpointFilter === 'all' && filtered.length > MAX_RENDER_UNFILTERED) {
    toRender = filtered.slice(0, MAX_RENDER_UNFILTERED);
    truncated = true;
  }

  const heatTimes = state.raceConfig.heatStartTimes || {};
  const lapsEnabled = !!state.raceConfig.lapsEnabled;

  list.innerHTML =
    toRender
      .map((r, index) => {
        const safeBib = escapeHtml(r.bib);
        const safeId = cssSafe(r.bib);
        const cpElapsed = getCheckpointElapsedMs(r, heatTimes);
        const verStatus = getCheckpointVerificationStatus(r);
        const cpLaps = Array.isArray(r.checkpoint_laps) && r.checkpoint_laps.length
          ? r.checkpoint_laps
          : (r.checkpoint_time ? [{ time: r.checkpoint_time, timestamp: r.checkpoint_timestamp || '' }] : []);
        const passCount = cpLaps.length;
        const showMulti = lapsEnabled || passCount > 1;

        let badgeColor = 'var(--text-muted)';
        let verPill = '';
        if (verStatus === 'verified') {
          badgeColor = 'var(--green)';
          verPill = '<span class="status-badge status-entregado">Verificado</span>';
        } else if (verStatus === 'missing_cp') {
          badgeColor = 'var(--red)';
          verPill = '<span class="status-badge status-no_retirado">Llegó sin PC</span>';
        } else {
          verPill = '<span class="status-badge status-pendiente">Sin pasar</span>';
        }

        let statusLine;
        if (r.checkpoint_time && cpElapsed !== null && cpElapsed >= 0) {
          statusLine = `Pasó a las <span class="mono">${escapeHtml(r.checkpoint_time)}</span> · parcial <span class="elapsed-tag">${msToClock(cpElapsed, true)}</span>`;
        } else if (r.checkpoint_time) {
          statusLine = `Pasó a las <span class="mono">${escapeHtml(r.checkpoint_time)}</span>`;
        } else if (verStatus === 'missing_cp') {
          statusLine = `Registró llegada (<span class="mono">${escapeHtml(r.arrival_time || r.net_time)}</span>) sin paso por punto de control`;
        } else {
          statusLine = 'Pendiente de pasar por el punto de control';
        }

        const chipsHtml =
          showMulti && cpLaps.length
            ? `<div class="laps-chips-row">${cpLaps
                .map(
                  (lp, idx) => `
                  <span class="lap-chip mono">
                    <strong>P${idx + 1}</strong>
                    ${escapeHtml(lp.time)}
                    <button type="button" class="lap-chip-del" data-action="cp-remove-pass" data-bib="${safeBib}" data-pass-idx="${idx}" title="Eliminar paso ${idx + 1}">×</button>
                  </span>
                `
                )
                .join('')}</div>`
            : '';

        const editOpen = !!state.checkpointEditOpen[r.bib];
        const rankBadge =
          r.checkpoint_time && state.checkpointFilter === 'done'
            ? `<span class="mono" style="font-weight:600; color:var(--green); margin-right:6px;">#${index + 1}</span>`
            : '';
        const metaInfo = [r.item ? 'Heat ' + r.item : 'Sin heat', r.age_group, r.gender]
          .filter(Boolean)
          .join(' · ');

        const actionsHtml = showMulti
          ? `
            <button type="button" class="btn btn-sm btn-green" data-action="cp-add-pass-now" data-bib="${safeBib}">+ Paso ahora</button>
            <button type="button" class="btn btn-sm btn-ghost" data-action="cp-toggle-edit" data-bib="${safeBib}">${editOpen ? 'Cerrar' : '+ Hora manual'}</button>
            ${passCount > 0 ? `<button type="button" class="btn btn-sm btn-red" data-action="cp-clear" data-bib="${safeBib}">Borrar</button>` : ''}
          `
          : `
            ${!r.checkpoint_time ? `<button type="button" class="btn btn-sm btn-green" data-action="cp-register-now" data-bib="${safeBib}">Registrar paso ahora</button>` : ''}
            <button type="button" class="btn btn-sm btn-ghost" data-action="cp-toggle-edit" data-bib="${safeBib}">${editOpen ? 'Cerrar' : r.checkpoint_time ? 'Editar hora' : 'Hora manual'}</button>
            ${r.checkpoint_time ? `<button type="button" class="btn btn-sm btn-red" data-action="cp-clear" data-bib="${safeBib}">Borrar</button>` : ''}
          `;

        return `
          <div class="runner-row">
            <div class="bib-badge mono" style="--badge-color:${badgeColor}">${safeBib}</div>
            <div class="runner-info">
              <div class="name">${rankBadge}${escapeHtml(fullName(r) || '(sin nombre)')}</div>
              <div class="meta">${escapeHtml(metaInfo)}</div>
              <div class="meta">${statusLine}</div>
              ${chipsHtml}
              ${
                editOpen
                  ? `
                <div class="arrival-time-box">
                  <input type="text" class="time-text-input" id="cp-edit-${safeId}" value="${showMulti ? '' : escapeHtml(r.checkpoint_time || '')}" placeholder="HH:MM:SS.cc" autocomplete="off">
                  <button type="button" class="btn btn-sm btn-primary" data-action="${showMulti ? 'cp-add-pass-manual' : 'cp-save-manual'}" data-bib="${safeBib}">${showMulti ? 'Agregar paso' : 'Guardar'}</button>
                  <button type="button" class="btn btn-sm btn-ghost" data-action="cp-toggle-edit" data-bib="${safeBib}">Cancelar</button>
                </div>
              `
                  : ''
              }
            </div>
            ${verPill}
            <div class="runner-actions">${actionsHtml}</div>
          </div>
        `;
      })
      .join('') +
    (truncated
      ? `<div class="search-hint" style="text-align:center; padding:10px;">Mostrando ${MAX_RENDER_UNFILTERED} de ${filtered.length} · usa el buscador o los filtros para acotar</div>`
      : '');
}

async function persistRunnerCheckpoint(r, description, { onAfterUpdate } = {}) {
  state.pendingLocalEdits[r.bib] = {
    ...state.pendingLocalEdits[r.bib],
    checkpoint_time: r.checkpoint_time,
    checkpoint_timestamp: r.checkpoint_timestamp,
    checkpoint_laps: r.checkpoint_laps,
    expectedVersion: r.version || 0,
    updatedAt: Date.now()
  };
  persistRunnersAndConfig();
  if (onAfterUpdate) onAfterUpdate();

  if (!state.gasUrl) return true;

  try {
    await submitOperation(
      'updateCheckpoint',
      () => ({
        bib: r.bib,
        checkpoint_time: r.checkpoint_time,
        checkpoint_timestamp: r.checkpoint_timestamp,
        checkpoint_laps: r.checkpoint_laps,
        expectedVersion: (r.version || 0) + countQueuedVersionBumps(r.bib)
      }),
      {
        description,
        onSuccess: res => {
          if (res && res.version) {
            r.version = res.version;
            if (state.pendingLocalEdits[r.bib] && state.pendingLocalEdits[r.bib].expectedVersion < r.version) {
              delete state.pendingLocalEdits[r.bib];
            }
            persistRunnersAndConfig();
          }
        }
      }
    );
    return true;
  } catch (err) {
    if (err.serverRejected && err.message && err.message.includes('Acción no reconocida')) {
      showToast('Actualiza CodigoAppsScript.gs (Nueva versión) para sincronizar el Punto de Control en Google Sheets. Guardado localmente.', true);
    }
    return false;
  }
}

export async function addCheckpointPassValue(bib, timeStr, callbacks = {}) {
  const r = findLocalRunnerByBib(bib);
  if (!r) return false;
  const cleanTime = sanitizeTime(timeStr);
  if (!cleanTime || timeStrToMs(cleanTime) === null) {
    showToast('Formato de hora inválido. Usa HH:MM:SS o HH:MM:SS.cc', true);
    return false;
  }

  const ts = officialTimestamp(state.serverClockOffsetMs);
  const current = Array.isArray(r.checkpoint_laps) ? [...r.checkpoint_laps] : [];
  current.push({ time: cleanTime, timestamp: ts });
  current.sort((a, b) => (a.time || '').localeCompare(b.time || ''));

  const latest = current[current.length - 1];
  r.checkpoint_laps = current;
  r.checkpoint_time = latest.time;
  r.checkpoint_timestamp = latest.timestamp;

  playFeedback('ok');
  const ok = await persistRunnerCheckpoint(r, `Paso PC ${current.length} dorsal ${r.bib}`, callbacks);
  if (ok) {
    showToast(`Paso ${current.length} en PC · ${fullName(r) || 'Dorsal ' + r.bib} (${cleanTime})`);
  }
  return ok;
}

export async function addCheckpointPassNow(bib, callbacks) {
  return addCheckpointPassValue(bib, nowTimeStr(state.serverClockOffsetMs, true), callbacks);
}

export async function addCheckpointPassManual(bib, callbacks) {
  const input = document.getElementById('cp-edit-' + cssSafe(bib));
  if (!input || !input.value.trim()) {
    showToast('Ingresa una hora válida (ej: 07:15:32.45)', true);
    return;
  }
  const saved = await addCheckpointPassValue(bib, input.value.trim(), callbacks);
  if (saved) {
    state.checkpointEditOpen[bib] = false;
    renderCheckpointList();
  }
}

export async function removeCheckpointPassAt(bib, passIdx, callbacks = {}) {
  const r = findLocalRunnerByBib(bib);
  if (!r || !Array.isArray(r.checkpoint_laps)) return false;
  const idx = Number(passIdx);
  if (isNaN(idx) || idx < 0 || idx >= r.checkpoint_laps.length) return false;
  if (!confirm(`¿Eliminar el paso ${idx + 1} (${r.checkpoint_laps[idx].time}) en PC de ${fullName(r) || 'Dorsal ' + r.bib}?`)) {
    return false;
  }
  const next = r.checkpoint_laps.filter((_, i) => i !== idx);
  const last = next.length ? next[next.length - 1] : null;
  r.checkpoint_laps = next;
  r.checkpoint_time = last ? last.time : '';
  r.checkpoint_timestamp = last ? last.timestamp : '';

  const ok = await persistRunnerCheckpoint(r, `Eliminar paso PC dorsal ${r.bib}`, callbacks);
  if (ok) showToast(`Paso en PC eliminado · ${fullName(r) || 'Dorsal ' + r.bib}`);
  return ok;
}

export async function saveCheckpointValue(bib, timeStr, callbacks = {}) {
  const r = findLocalRunnerByBib(bib);
  if (!r) return false;
  const cleanTime = timeStr ? sanitizeTime(timeStr) : '';
  if (timeStr && timeStrToMs(cleanTime) === null) {
    showToast('Formato de hora inválido. Usa HH:MM:SS o HH:MM:SS.cc', true);
    return false;
  }

  const ts = cleanTime ? officialTimestamp(state.serverClockOffsetMs) : '';
  r.checkpoint_time = cleanTime;
  r.checkpoint_timestamp = ts;
  r.checkpoint_laps = cleanTime ? [{ time: cleanTime, timestamp: ts }] : [];

  if (cleanTime) playFeedback('ok');
  const ok = await persistRunnerCheckpoint(
    r,
    cleanTime ? 'Registro en Punto de Control' : 'Eliminación de Punto de Control',
    callbacks
  );
  if (ok) {
    showToast(
      cleanTime
        ? `${fullName(r) || 'Dorsal ' + r.bib}: verificado en PC (${cleanTime})`
        : `${fullName(r) || 'Dorsal ' + r.bib}: paso en PC borrado`
    );
  }
  return ok;
}

export async function registerCheckpointNow(bib, callbacks) {
  return saveCheckpointValue(bib, nowTimeStr(state.serverClockOffsetMs, true), callbacks);
}

export function toggleCheckpointEdit(bib) {
  state.checkpointEditOpen[bib] = !state.checkpointEditOpen[bib];
  renderCheckpointList();
}

export async function saveCheckpointManual(bib, callbacks) {
  const input = document.getElementById('cp-edit-' + cssSafe(bib));
  if (!input || !input.value.trim()) {
    showToast('Ingresa una hora válida (ej: 07:15:32.45)', true);
    return;
  }
  const saved = await saveCheckpointValue(bib, input.value.trim(), callbacks);
  if (saved) {
    state.checkpointEditOpen[bib] = false;
    renderCheckpointList();
  }
}

export async function clearCheckpoint(bib, callbacks) {
  const r = findLocalRunnerByBib(bib);
  if (r && r.checkpoint_laps && r.checkpoint_laps.length > 1) {
    if (!confirm(`¿Borrar los ${r.checkpoint_laps.length} pasos en PC de ${fullName(r) || 'Dorsal ' + r.bib}?`)) {
      return false;
    }
  }
  return saveCheckpointValue(bib, '', callbacks);
}

export function captureBlankCheckpointTimestamp({ onAfterUpdate } = {}) {
  const time = nowTimeStr(state.serverClockOffsetMs, true);
  const ts = officialTimestamp(state.serverClockOffsetMs);
  const operationId = newId();
  const entryId = 'cpcap-' + newId();

  playFeedback('capture');

  const entry = {
    id: entryId,
    serverId: entryId,
    bib: '',
    time,
    recorded_at: ts,
    matched: false,
    was_official: false,
    pending: false
  };
  state.checkpointLog.unshift(entry);
  state.checkpointLog = state.checkpointLog.slice(0, MAX_QUICK_LOG_ITEMS);
  renderCheckpointQuickLog();
  showToast(`Paso capturado en PC: ${time} — asigna el dorsal abajo`);
  if (onAfterUpdate) onAfterUpdate();

  if (!state.gasUrl) return;

  enqueueSubmit(async () => {
    try {
      const result = await gasPost({
        action: 'quickCheckpoint',
        bib: '',
        time,
        checkpoint_timestamp: ts,
        lapsMode: !!state.raceConfig.lapsEnabled,
        logId: entryId,
        operationId
      });
      const e = state.checkpointLog.find(x => x.id === entryId);
      if (e && result.id) e.serverId = result.id;
    } catch (err) {
      if (err.serverRejected && err.message && err.message.includes('Acción no reconocida')) return;
      state.offlineQueue.push({
        operationId,
        action: 'quickCheckpoint',
        payload: { bib: '', time, checkpoint_timestamp: ts, lapsMode: !!state.raceConfig.lapsEnabled, logId: entryId },
        description: `Marca PC sin dorsal ${time}`,
        createdAt: ts,
        deviceId: state.deviceId,
        entryId,
        attempts: 0
      });
      persistOfflineQueue();
      updateOfflineBadge();
    }
  });
}

export function quickRegisterCheckpoint({ bibOverride = null, skipFocus = false, onAfterUpdate } = {}) {
  const input = document.getElementById('cp-quick-bib-input');
  const rawBib = bibOverride !== null ? String(bibOverride).trim() : (input ? input.value.trim() : '');
  if (!rawBib) return { ok: false };

  const localRunner = findLocalRunnerByBib(rawBib);
  const bib = localRunner ? localRunner.bib : rawBib;

  const time = nowTimeStr(state.serverClockOffsetMs, true);
  const ts = officialTimestamp(state.serverClockOffsetMs);
  const operationId = newId();
  const entryId = 'cpq-' + newId();
  const lapsMode = !!state.raceConfig.lapsEnabled;

  if (bibOverride === null && input) {
    input.value = '';
    if (!skipFocus) input.focus();
  }

  if (lapsMode && localRunner && localRunner.checkpoint_laps && localRunner.checkpoint_laps.length) {
    const lastPass = localRunner.checkpoint_laps[localRunner.checkpoint_laps.length - 1];
    const prevMs = timeStrToMs(lastPass.time);
    const curMs = timeStrToMs(time);
    if (prevMs !== null && curMs !== null && Math.abs(curMs - prevMs) < MIN_CP_GAP_MS) {
      playFeedback('error');
      showToast(`Dorsal ${bib} ya pasó por PC hace menos de 8 segundos (protección contra doble toque).`, true);
      return { ok: false, tooSoon: true, bib, time };
    }
  }

  playFeedback('capture');

  let optimisticLapNum = 0;
  let setOptimistic = false;

  if (localRunner) {
    if (lapsMode) {
      const next = Array.isArray(localRunner.checkpoint_laps) ? [...localRunner.checkpoint_laps] : [];
      next.push({ time, timestamp: ts });
      localRunner.checkpoint_laps = next;
      localRunner.checkpoint_time = time;
      localRunner.checkpoint_timestamp = ts;
      optimisticLapNum = next.length;
      setOptimistic = true;
    } else if (!localRunner.checkpoint_time) {
      localRunner.checkpoint_laps = [{ time, timestamp: ts }];
      localRunner.checkpoint_time = time;
      localRunner.checkpoint_timestamp = ts;
      optimisticLapNum = 1;
      setOptimistic = true;
    }

    if (setOptimistic) {
      state.pendingLocalEdits[bib] = {
        ...state.pendingLocalEdits[bib],
        checkpoint_time: time,
        checkpoint_timestamp: ts,
        checkpoint_laps: localRunner.checkpoint_laps,
        expectedVersion: localRunner.version || 0,
        updatedAt: Date.now()
      };
      persistRunnersAndConfig();
    }
  }

  const entry = {
    id: entryId,
    serverId: entryId,
    bib,
    time,
    recorded_at: ts,
    lapNumber: optimisticLapNum || undefined,
    pending: !!state.gasUrl
  };
  state.checkpointLog.unshift(entry);
  state.checkpointLog = state.checkpointLog.slice(0, MAX_QUICK_LOG_ITEMS);

  if (localRunner && isNoRetirado(localRunner)) {
    showToast(`Aviso: Dorsal ${bib} (${fullName(localRunner)}) figura como NO RETIRADO, pero se registró su paso en PC (${time}).`, true);
  }

  if (!state.gasUrl) {
    entry.pending = false;
    entry.matched = !!localRunner;
    entry.was_official = setOptimistic;
    entry.runnerName = localRunner ? fullName(localRunner) : '';
    renderCheckpointQuickLog();
    renderCheckpointStats();
    if (localRunner && setOptimistic) {
      showToast(
        lapsMode
          ? `Paso ${optimisticLapNum} PC · ${fullName(localRunner) || 'Dorsal ' + bib} (${time})`
          : `${fullName(localRunner) || 'Dorsal ' + bib}: verificado en PC (${time})`
      );
    }
    if (onAfterUpdate) onAfterUpdate();
    return {
      ok: true,
      bib,
      time,
      matched: !!localRunner,
      runnerName: localRunner ? fullName(localRunner) : '',
      lapNumber: optimisticLapNum || undefined
    };
  }

  renderCheckpointQuickLog();
  renderCheckpointStats();
  if (onAfterUpdate) onAfterUpdate();

  enqueueSubmit(async () => {
    try {
      const result = await gasPost({
        action: 'quickCheckpoint',
        bib,
        time,
        checkpoint_timestamp: ts,
        lapsMode,
        logId: entryId,
        operationId
      });

      const e = state.checkpointLog.find(x => x.id === entryId);
      if (e) {
        e.pending = false;
        e.serverId = result.id || entryId;
        e.matched = result.matched;
        e.was_official = result.wasOfficial;
        e.tooSoon = !!result.tooSoon;
        if (result.lapNumber) e.lapNumber = result.lapNumber;
        e.existingTime = result.existingTime;
        e.runnerName = result.runnerName;
      }

      const r = findLocalRunnerByBib(bib);
      if (r && result.wasOfficial) {
        r.checkpoint_time = time;
        r.checkpoint_timestamp = ts;
        if (Array.isArray(result.laps) && result.laps.length) {
          r.checkpoint_laps = result.laps;
        }
        if (result.version) {
          r.version = result.version;
          if (state.pendingLocalEdits[r.bib] && state.pendingLocalEdits[r.bib].expectedVersion < r.version) {
            delete state.pendingLocalEdits[r.bib];
          }
        }
        persistRunnersAndConfig();
      } else if (r && setOptimistic && !result.wasOfficial && !lapsMode && result.existingTime) {
        r.checkpoint_time = result.existingTime;
        delete state.pendingLocalEdits[r.bib];
        persistRunnersAndConfig();
      }

      if (!result.matched) {
        playFeedback('error');
        showToast(`Dorsal ${bib} no encontrado. Guardado en historial de PC para revisar.`, true);
      } else if (result.tooSoon) {
        playFeedback('error');
        showToast(`Dorsal ${bib} pasó muy seguido (<8s), ignorado.`, true);
      } else if (result.wasOfficial) {
        const lapLabel = lapsMode && (result.lapNumber || optimisticLapNum)
          ? `Paso ${result.lapNumber || optimisticLapNum} · `
          : '';
        showToast(`${lapLabel}${result.runnerName || 'Dorsal ' + bib}: verificado en PC (${time})`);
      } else {
        showToast(`Dorsal ${bib} ya tenía paso en PC a las ${result.existingTime}`, true);
      }

      renderCheckpointQuickLog();
      renderCheckpointStats();
      if (onAfterUpdate) onAfterUpdate();
    } catch (err) {
      if (err.serverRejected && err.message && err.message.includes('Acción no reconocida')) {
        const e = state.checkpointLog.find(x => x.id === entryId);
        if (e) {
          e.pending = false;
          e.matched = !!localRunner;
          e.was_official = setOptimistic;
          e.runnerName = localRunner ? fullName(localRunner) : '';
        }
        renderCheckpointQuickLog();
        showToast('Actualiza CodigoAppsScript.gs (Nueva versión) para sincronizar el Punto de Control en la nube. Guardado localmente.', true);
        return;
      }

      if (err.serverRejected && !(err.message || '').toLowerCase().includes('candado')) {
        const e = state.checkpointLog.find(x => x.id === entryId);
        if (e) {
          e.pending = false;
          e.error = true;
        }
        showToast(`No se pudo registrar dorsal ${bib} en PC: ${err.message}`, true);
        renderCheckpointQuickLog();
        return;
      }

      state.offlineQueue.push({
        operationId,
        action: 'quickCheckpoint',
        payload: { bib, time, checkpoint_timestamp: ts, lapsMode, logId: entryId },
        description: `Paso PC dorsal ${bib}`,
        createdAt: ts,
        deviceId: state.deviceId,
        entryId,
        attempts: 0
      });
      persistOfflineQueue();
      updateOfflineBadge();

      const e = state.checkpointLog.find(x => x.id === entryId);
      if (e) {
        e.pending = false;
        e.matched = !!localRunner;
        e.was_official = setOptimistic || !localRunner;
        e.runnerName = localRunner ? fullName(localRunner) : 'Offline (Dorsal no local)';
      }

      showToast(`Desconectado: Dorsal ${bib} guardado en PC a las ${time}. Se subirá automáticamente.`);
      renderCheckpointQuickLog();
      if (onAfterUpdate) onAfterUpdate();
    }
  });

  return {
    ok: true,
    bib,
    time,
    matched: !!localRunner,
    runnerName: localRunner ? fullName(localRunner) : '',
    lapNumber: optimisticLapNum || undefined
  };
}
