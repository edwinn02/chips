import {
  GAS_URL_KEY,
  LAST_SYNC_KEY,
  TIMING_MODULE_KEY,
  DEVICE_ID_KEY,
  RUNNERS_CACHE_KEY,
  CONFIG_CACHE_KEY,
  OFFLINE_QUEUE_KEY,
  LOGO_KEY,
  DATA_REV_KEY,
  SOUND_ENABLED_KEY
} from './config.js';
import { newId } from './utils.js';
import { sanitizeTime } from './timing.js';

export function normalizeRunner(r) {
  return {
    ...r,
    bib: r.bib === undefined || r.bib === null ? '' : String(r.bib).trim(),
    epc: r.epc === undefined || r.epc === null ? '' : String(r.epc).trim(),
    status: r.status || 'pendiente',
    delivered_at: r.delivered_at || null,
    returned_at: r.returned_at || null,
    arrival_time: sanitizeTime(r.arrival_time),
    arrival_timestamp: r.arrival_timestamp || '',
    net_time: sanitizeTime(r.net_time),
    version: Number(r.version || 0)
  };
}

function safeJsonParse(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

const storage = typeof localStorage !== 'undefined' ? localStorage : null;

function safeStorageGet(key) {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch (_) {
    return null;
  }
}

function safeStorageRemove(key) {
  if (!storage) return;
  try {
    storage.removeItem(key);
  } catch (_) {}
}

function safeStorageSet(key, value) {
  if (!storage) return true;
  try {
    storage.setItem(key, value);
    return true;
  } catch (err) {
    console.warn(`No se pudo guardar ${key} en localStorage:`, err);
    return false;
  }
}

let storedDeviceId = safeStorageGet(DEVICE_ID_KEY);
if (!storedDeviceId) {
  storedDeviceId = 'device-' + newId();
  safeStorageSet(DEVICE_ID_KEY, storedDeviceId);
}

const cachedConfig = safeJsonParse(safeStorageGet(CONFIG_CACHE_KEY), {});

export const state = {
  runners: safeJsonParse(safeStorageGet(RUNNERS_CACHE_KEY), []).map(normalizeRunner),
  gasUrl: safeStorageGet(GAS_URL_KEY) || '',
  lastSync: safeStorageGet(LAST_SYNC_KEY) || null,
  dataRev: safeStorageGet(DATA_REV_KEY) || '',
  isTimingEnabled: safeStorageGet(TIMING_MODULE_KEY) === 'true',
  soundEnabled: safeStorageGet(SOUND_ENABLED_KEY) !== 'false',
  offlineQueue: safeJsonParse(safeStorageGet(OFFLINE_QUEUE_KEY), []),
  deviceId: storedDeviceId,
  appLogoBase64: safeStorageGet(LOGO_KEY) || '',
  raceConfig: {
    raceName: cachedConfig.raceName || '',
    raceDate: cachedConfig.raceDate || '',
    heatStartTimes: cachedConfig.heatStartTimes || {},
    eventStats: cachedConfig.eventStats || null
  },
  serverClockOffsetMs: 0,
  clockIsSynced: false,
  pollTimer: null,
  isSyncing: false,
  isPosting: false,
  pendingLocalEdits: {},
  arrivalEditOpen: {},
  arrivalLog: [],
  activeView: 'dashboard',
  currentFilter: 'all',
  currentQuery: '',
  arrivalFilter: 'all',
  arrivalQuery: '',
  quickEntrySeq: 0
};

export function persistRunnersAndConfig() {
  safeStorageSet(RUNNERS_CACHE_KEY, JSON.stringify(state.runners));
  safeStorageSet(CONFIG_CACHE_KEY, JSON.stringify(state.raceConfig));
}

export function persistOfflineQueue() {
  const serializable = state.offlineQueue.map(({ applyLocal, ...op }) => op);
  return safeStorageSet(OFFLINE_QUEUE_KEY, JSON.stringify(serializable));
}

export function persistLastSync(iso) {
  state.lastSync = iso;
  if (iso) safeStorageSet(LAST_SYNC_KEY, iso);
  else safeStorageRemove(LAST_SYNC_KEY);
}

export function persistDataRev(rev) {
  state.dataRev = rev || '';
  if (state.dataRev) safeStorageSet(DATA_REV_KEY, state.dataRev);
  else safeStorageRemove(DATA_REV_KEY);
}

export function persistGasUrl(url) {
  state.gasUrl = url;
  safeStorageSet(GAS_URL_KEY, url);
}

export function persistTimingEnabled(enabled) {
  state.isTimingEnabled = !!enabled;
  safeStorageSet(TIMING_MODULE_KEY, String(state.isTimingEnabled));
}

export function persistSoundEnabled(enabled) {
  state.soundEnabled = !!enabled;
  safeStorageSet(SOUND_ENABLED_KEY, String(state.soundEnabled));
}

export function persistLogo(base64) {
  state.appLogoBase64 = base64 || '';
  if (state.appLogoBase64) return safeStorageSet(LOGO_KEY, state.appLogoBase64);
  safeStorageRemove(LOGO_KEY);
  return true;
}

export function countQueuedVersionBumps(bib) {
  return state.offlineQueue.filter(
    op =>
      (op.action === 'updateStatus' || op.action === 'updateArrival' || op.action === 'quickArrival') &&
      op.payload &&
      String(op.payload.bib) === String(bib)
  ).length;
}
