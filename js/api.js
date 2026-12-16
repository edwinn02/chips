import { POLL_INTERVAL_MS, DEFAULT_RACE_ID } from './config.js';
import {
  state,
  normalizeRunner,
  persistRunnersAndConfig,
  persistRaces,
  persistOfflineQueue,
  persistLastSync,
  persistDataRev
} from './state.js';
import { newId, fmtDate } from './utils.js';
import { sanitizeTime, officialTimestamp } from './timing.js';
import { showToast, setSyncStatus, updateOfflineBadge, updateClockStatus } from './ui/toast.js';

let submitQueue = Promise.resolve();
let onDataUpdated = () => {};
let onExplicitSync = () => {};

export function registerSyncCallbacks({ onUpdate, onExplicit } = {}) {
  if (onUpdate) onDataUpdated = onUpdate;
  if (onExplicit) onExplicitSync = onExplicit;
}

export function enqueueSubmit(taskFn) {
  return new Promise((resolve, reject) => {
    submitQueue = submitQueue.then(async () => {
      try {
        const val = await taskFn();
        resolve(val);
      } catch (err) {
        reject(err);
      }
    });
  });
}

function updateServerClock(serverTime, requestStarted) {
  if (!serverTime) return;
  const parsed = new Date(serverTime).getTime();
  if (isNaN(parsed)) return;
  const midpoint = requestStarted + (Date.now() - requestStarted) / 2;
  state.serverClockOffsetMs = parsed - midpoint;
  state.clockIsSynced = true;
  updateClockStatus();
}

export async function gasGet(forceFull = false, raceId = state.activeRaceId) {
  const sep = state.gasUrl.includes('?') ? '&' : '?';
  const raceParam = `raceId=${encodeURIComponent(raceId || DEFAULT_RACE_ID)}&`;
  const revParam = (!forceFull && state.dataRev) ? `rev=${encodeURIComponent(state.dataRev)}&` : '';
  const bustUrl = `${state.gasUrl}${sep}${raceParam}${revParam}_ts=${Date.now()}`;
  const requestStarted = Date.now();
  const res = await fetch(bustUrl, { method: 'GET', cache: 'no-store' });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || 'Error al leer los datos');
  updateServerClock(data.serverTime, requestStarted);
  return data;
}

export async function gasPost(payload) {
  state.isPosting = true;
  const requestStarted = Date.now();
  try {
    const body = {
      ...payload,
      raceId: payload.raceId || state.activeRaceId || DEFAULT_RACE_ID,
      operationId: payload.operationId || newId(),
      deviceId: state.deviceId,
      clientTime: payload.clientTime || officialTimestamp(state.serverClockOffsetMs)
    };
    const res = await fetch(state.gasUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body),
      cache: 'no-store'
    });
    const data = await res.json();
    if (data.serverTime) updateServerClock(data.serverTime, requestStarted);
    if (!data.ok) {
      const error = new Error(data.error || 'Error al guardar los datos');
      error.serverRejected = true;
      throw error;
    }
    if (data.rev && (!data.raceId || data.raceId === state.activeRaceId)) {
      persistDataRev(data.rev);
    }
    if (Array.isArray(data.races) && data.races.length) {
      state.races = data.races;
      persistRaces();
    }
    return data;
  } finally {
    state.isPosting = false;
  }
}

export function makeOperation(action, payload, description, operationId) {
  return {
    operationId: operationId || newId(),
    raceId: state.activeRaceId || DEFAULT_RACE_ID,
    action,
    payload,
    description,
    createdAt: officialTimestamp(state.serverClockOffsetMs),
    deviceId: state.deviceId,
    attempts: 0
  };
}

function isRetryableServerError(err) {
  if (!err || !err.message) return false;
  const msg = err.message.toLowerCase();
  return msg.includes('candado') || msg.includes('lock') || msg.includes('tiempo de espera');
}

/**
 * Envía una operación secuencialmente. `payloadOrBuilder` puede ser un objeto o una función
 * que construye el payload al momento real de ejecutarse en la cola (evitando expectedVersion obsoleto).
 */
export async function submitOperation(action, payloadOrBuilder, options = {}) {
  const opId = options.operationId || newId();
  const description = options.description || action;
  if (options.applyLocal) options.applyLocal();

  return enqueueSubmit(async () => {
    const payload = typeof payloadOrBuilder === 'function' ? payloadOrBuilder() : payloadOrBuilder;
    const operation = makeOperation(action, payload, description, opId);

    try {
      const result = await gasPost({ action, ...payload, operationId: operation.operationId });
      if (options.onSuccess) options.onSuccess(result);
      if (result.conflict) {
        showToast(result.message || 'Otro dispositivo modificó este registro. Se cargó la versión más reciente.', true);
        await syncFromSheet(false, true);
      }
      return result;
    } catch (err) {
      if (err.serverRejected && !isRetryableServerError(err)) {
        showToast(err.message, true);
        throw err;
      }

      if (options.skipOfflineQueue) {
        showToast(`No se pudo completar "${description}": sin conexión o servidor ocupado. Reintenta cuando haya red.`, true);
        throw err;
      }

      state.offlineQueue.push(operation);
      const saved = persistOfflineQueue();
      updateOfflineBadge();
      if (!saved) {
        state.offlineQueue.pop();
        updateOfflineBadge();
        showToast(`Sin espacio local para encolar "${description}". Reintenta con conexión.`, true);
        throw err;
      }

      const reason = isRetryableServerError(err) ? 'por congestión del servidor' : 'sin conexión';
      showToast(`${description} guardada ${reason}. Se sincronizará automáticamente.`);
      return { queued: true, operationId: operation.operationId };
    }
  });
}

export async function syncFromSheet(showLoadingState = false, forceFull = false) {
  if (!state.gasUrl) {
    setSyncStatus(null, 'Sin configurar');
    return;
  }
  if (state.isSyncing) return;
  const requestedRaceId = state.activeRaceId || DEFAULT_RACE_ID;
  state.isSyncing = true;
  if (showLoadingState) setSyncStatus('syncing', 'Sincronizando…');

  try {
    const data = await gasGet(showLoadingState || forceFull, requestedRaceId);

    // Si el usuario cambió de carrera mientras la petición estaba en vuelo, descartar esta respuesta
    if (requestedRaceId !== state.activeRaceId) return;

    if (Array.isArray(data.races) && data.races.length) {
      state.races = data.races;
      persistRaces();
    }

    if (data.unchanged) {
      const nowIso = new Date().toISOString();
      persistLastSync(nowIso);
      setSyncStatus('ok', 'Conectado · ' + fmtDate(nowIso));
      return;
    }

    if (data.rev) persistDataRev(data.rev);

    const serverRunners = (data.runners || []).map(normalizeRunner);
    const now = Date.now();

    state.runners = serverRunners.map(sr => {
      const pending = state.pendingLocalEdits[sr.bib];
      if (!pending) return sr;

      if (sr.version > pending.expectedVersion || now - pending.updatedAt > 60000) {
        delete state.pendingLocalEdits[sr.bib];
        return sr;
      }

      return {
        ...sr,
        status: pending.status !== undefined ? pending.status : sr.status,
        delivered_at: pending.delivered_at !== undefined ? pending.delivered_at : sr.delivered_at,
        returned_at: pending.returned_at !== undefined ? pending.returned_at : sr.returned_at,
        arrival_time: pending.arrival_time !== undefined ? pending.arrival_time : sr.arrival_time,
        arrival_timestamp: pending.arrival_timestamp !== undefined ? pending.arrival_timestamp : sr.arrival_timestamp,
        net_time: pending.net_time !== undefined ? pending.net_time : sr.net_time,
        penalty_sec: pending.penalty_sec !== undefined ? pending.penalty_sec : sr.penalty_sec,
        laps: pending.laps !== undefined ? pending.laps : sr.laps,
        checkpoint_time: pending.checkpoint_time !== undefined ? pending.checkpoint_time : sr.checkpoint_time,
        checkpoint_timestamp: pending.checkpoint_timestamp !== undefined ? pending.checkpoint_timestamp : sr.checkpoint_timestamp,
        checkpoint_laps: pending.checkpoint_laps !== undefined ? pending.checkpoint_laps : sr.checkpoint_laps
      };
    });

    const incomingConfig = data.config || {};
    const sanitizedHeats = {};
    if (incomingConfig.heatStartTimes) {
      for (const heat in incomingConfig.heatStartTimes) {
        sanitizedHeats[heat] = sanitizeTime(incomingConfig.heatStartTimes[heat]);
      }
    }
    state.raceConfig = {
      raceName: incomingConfig.raceName || '',
      raceDate: incomingConfig.raceDate || '',
      heatStartTimes: sanitizedHeats,
      lapsEnabled: incomingConfig.lapsEnabled !== undefined ? !!incomingConfig.lapsEnabled : !!state.raceConfig.lapsEnabled,
      checkpointName: incomingConfig.checkpointName || state.raceConfig.checkpointName || 'Punto de Control',
      eventStats: incomingConfig.eventStats || null
    };

    state.arrivalLog = (data.arrivalLog || []).map(e => ({ ...e, time: sanitizeTime(e.time) }));
    if (Array.isArray(data.checkpointLog)) {
      state.checkpointLog = data.checkpointLog.map(e => ({ ...e, time: sanitizeTime(e.time) }));
    }

    persistRunnersAndConfig();
    const nowIso = new Date().toISOString();
    persistLastSync(nowIso);
    setSyncStatus('ok', 'Conectado · ' + fmtDate(nowIso));

    if (showLoadingState) onExplicitSync();
    onDataUpdated();
  } catch (err) {
    console.error(err);
    setSyncStatus('error', 'Sin conexión con Google Sheets');
    if (showLoadingState) showToast('No se pudo sincronizar: ' + err.message, true);
  } finally {
    state.isSyncing = false;
  }
}

function applyQuickLogResult(entry, result) {
  if (!entry || !entry.entryId || !result) return;
  const targetLog = entry.action === 'quickCheckpoint' ? state.checkpointLog : state.arrivalLog;
  const logItem = targetLog.find(x => x.id === entry.entryId);
  if (!logItem) return;
  logItem.pending = false;
  if (result.id) logItem.serverId = result.id;
  if (result.matched !== undefined) logItem.matched = result.matched;
  if (result.wasOfficial !== undefined) logItem.was_official = result.wasOfficial;
  if (result.existingTime !== undefined) logItem.existingTime = result.existingTime;
  if (result.runnerName !== undefined) logItem.runnerName = result.runnerName;
}

async function processOfflineSequentially() {
  while (state.offlineQueue.length) {
    const entry = state.offlineQueue[0];
    try {
      const payload = entry.payload || { bib: entry.bib, time: entry.time };
      const result = await gasPost({
        action: entry.action || 'quickArrival',
        raceId: entry.raceId || DEFAULT_RACE_ID,
        ...payload,
        operationId: entry.operationId
      });
      state.offlineQueue.shift();
      persistOfflineQueue();
      updateOfflineBadge();
      applyQuickLogResult(entry, result);
      if (result.conflict) {
        showToast(result.message || `Conflicto al sincronizar ${entry.description}`, true);
      }
    } catch (err) {
      if (err.serverRejected && !isRetryableServerError(err)) {
        state.offlineQueue.shift();
        persistOfflineQueue();
        updateOfflineBadge();
        showToast(`Operación descartada (${entry.description}): ${err.message}`, true);
        continue;
      }
      entry.attempts = (entry.attempts || 0) + 1;
      persistOfflineQueue();
      break;
    }
  }
}

export async function processOfflineQueue() {
  if (state.isSyncing || state.isPosting || !state.gasUrl || !state.offlineQueue.length) return;
  state.isSyncing = true;
  const hadOffline = state.offlineQueue.length > 0;

  try {
    if (state.offlineQueue.length > 1) {
      const batchOps = state.offlineQueue.map(entry => ({
        action: entry.action || 'quickArrival',
        raceId: entry.raceId || DEFAULT_RACE_ID,
        ...(entry.payload || { bib: entry.bib, time: entry.time }),
        operationId: entry.operationId,
        clientTime: entry.createdAt
      }));

      try {
        const batchResp = await gasPost({ action: 'batchOperations', operations: batchOps });
        const results = batchResp.results || [];
        const remaining = [];

        state.offlineQueue.forEach((entry, idx) => {
          const item = results[idx];
          if (item && item.ok) {
            applyQuickLogResult(entry, item.result);
            if (item.result && item.result.conflict) {
              showToast(item.result.message || `Conflicto al sincronizar ${entry.description}`, true);
            }
          } else {
            entry.attempts = (entry.attempts || 0) + 1;
            remaining.push(entry);
          }
        });

        state.offlineQueue = remaining;
        persistOfflineQueue();
        updateOfflineBadge();
      } catch (err) {
        // Fallback automático si el Google Apps Script desplegado aún es v2 (sin batchOperations)
        if (err.serverRejected && err.message && err.message.includes('Acción no reconocida')) {
          await processOfflineSequentially();
        } else {
          state.offlineQueue.forEach(op => { op.attempts = (op.attempts || 0) + 1; });
          persistOfflineQueue();
        }
      }
    } else {
      await processOfflineSequentially();
    }
  } finally {
    state.isSyncing = false;
  }

  if (hadOffline && state.offlineQueue.length === 0) {
    showToast('¡Modo Offline sincronizado!');
    updateOfflineBadge();
    await syncFromSheet(false, true);
  }
}

export function startPolling() {
  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = setInterval(() => {
    if (state.isPosting || state.isSyncing) return;
    if (state.offlineQueue.length) {
      processOfflineQueue();
    } else if (document.visibilityState === 'visible') {
      syncFromSheet(false, false);
    }
  }, POLL_INTERVAL_MS);
}
