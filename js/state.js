import {
  GAS_URL_KEY,
  LAST_SYNC_KEY,
  TIMING_MODULE_KEY,
  CHECKPOINT_MODULE_KEY,
  DEVICE_ID_KEY,
  RUNNERS_CACHE_KEY,
  CONFIG_CACHE_KEY,
  OFFLINE_QUEUE_KEY,
  LOGO_KEY,
  DATA_REV_KEY,
  SOUND_ENABLED_KEY,
  ACTIVE_RACE_ID_KEY,
  RACES_LIST_KEY,
  DEFAULT_RACE_ID
} from './config.js';
import { newId } from './utils.js';
import { sanitizeTime } from './timing.js';

export function parseRunnerLaps(rawLaps, fallbackArrival, fallbackTs) {
  let list = [];
  if (Array.isArray(rawLaps)) {
    list = rawLaps;
  } else if (typeof rawLaps === 'string' && rawLaps.trim()) {
    try {
      const parsed = JSON.parse(rawLaps);
      if (Array.isArray(parsed)) list = parsed;
    } catch (_) {}
  }

  const normalized = list
    .filter(x => x && x.time)
    .map(x => ({
      time: sanitizeTime(x.time),
      timestamp: x.timestamp ? String(x.timestamp) : ''
    }))
    .filter(x => !!x.time);

  if (!normalized.length && fallbackArrival) {
    normalized.push({
      time: sanitizeTime(fallbackArrival),
      timestamp: fallbackTs ? String(fallbackTs) : ''
    });
  }
  return normalized;
}

export function normalizeRunner(r) {
  const arrivalTime = sanitizeTime(r.arrival_time);
  const arrivalTs = r.arrival_timestamp || '';
  const checkpointTime = sanitizeTime(r.checkpoint_time);
  const checkpointTs = r.checkpoint_timestamp || '';
  return {
    ...r,
    bib: r.bib === undefined || r.bib === null ? '' : String(r.bib).trim(),
    epc: r.epc === undefined || r.epc === null ? '' : String(r.epc).trim(),
    status: r.status || 'pendiente',
    delivered_at: r.delivered_at || null,
    returned_at: r.returned_at || null,
    arrival_time: arrivalTime,
    arrival_timestamp: arrivalTs,
    net_time: sanitizeTime(r.net_time),
    penalty_sec: Math.max(0, Number(r.penalty_sec || 0) || 0),
    laps: parseRunnerLaps(r.laps, arrivalTime, arrivalTs),
    checkpoint_time: checkpointTime,
    checkpoint_timestamp: checkpointTs,
    checkpoint_laps: parseRunnerLaps(r.checkpoint_laps, checkpointTime, checkpointTs),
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

export function runnersCacheKeyFor(raceId) {
  const id = raceId || DEFAULT_RACE_ID;
  return id === DEFAULT_RACE_ID ? RUNNERS_CACHE_KEY : `${RUNNERS_CACHE_KEY}_${id}`;
}

export function configCacheKeyFor(raceId) {
  const id = raceId || DEFAULT_RACE_ID;
  return id === DEFAULT_RACE_ID ? CONFIG_CACHE_KEY : `${CONFIG_CACHE_KEY}_${id}`;
}

export function revCacheKeyFor(raceId) {
  const id = raceId || DEFAULT_RACE_ID;
  return id === DEFAULT_RACE_ID ? DATA_REV_KEY : `${DATA_REV_KEY}_${id}`;
}

let storedDeviceId = safeStorageGet(DEVICE_ID_KEY);
if (!storedDeviceId) {
  storedDeviceId = 'device-' + newId();
  safeStorageSet(DEVICE_ID_KEY, storedDeviceId);
}

const initialRaceId = safeStorageGet(ACTIVE_RACE_ID_KEY) || DEFAULT_RACE_ID;
const storedRaces = safeJsonParse(safeStorageGet(RACES_LIST_KEY), null);
const defaultRaces = [{ id: DEFAULT_RACE_ID, name: 'Carrera principal', date: '' }];
const initialRaces = Array.isArray(storedRaces) && storedRaces.length ? storedRaces : defaultRaces;
const cachedConfig = safeJsonParse(safeStorageGet(configCacheKeyFor(initialRaceId)), {});

export const state = {
  activeRaceId: initialRaceId,
  races: initialRaces,
  runners: safeJsonParse(safeStorageGet(runnersCacheKeyFor(initialRaceId)), []).map(normalizeRunner),
  gasUrl: safeStorageGet(GAS_URL_KEY) || '',
  lastSync: safeStorageGet(LAST_SYNC_KEY) || null,
  dataRev: safeStorageGet(revCacheKeyFor(initialRaceId)) || '',
  isTimingEnabled: safeStorageGet(TIMING_MODULE_KEY) === 'true',
  isCheckpointEnabled: safeStorageGet(CHECKPOINT_MODULE_KEY) === 'true',
  soundEnabled: safeStorageGet(SOUND_ENABLED_KEY) !== 'false',
  offlineQueue: safeJsonParse(safeStorageGet(OFFLINE_QUEUE_KEY), []),
  deviceId: storedDeviceId,
  appLogoBase64: safeStorageGet(LOGO_KEY) || '',
  raceConfig: {
    raceName: cachedConfig.raceName || '',
    raceDate: cachedConfig.raceDate || '',
    heatStartTimes: cachedConfig.heatStartTimes || {},
    lapsEnabled: !!cachedConfig.lapsEnabled,
    checkpointName: cachedConfig.checkpointName || 'Punto de Control',
    eventStats: cachedConfig.eventStats || null
  },
  serverClockOffsetMs: 0,
  clockIsSynced: false,
  pollTimer: null,
  isSyncing: false,
  isPosting: false,
  pendingLocalEdits: {},
  arrivalEditOpen: {},
  checkpointEditOpen: {},
  arrivalLog: [],
  checkpointLog: [],
  activeView: 'dashboard',
  currentFilter: 'all',
  currentQuery: '',
  arrivalFilter: 'all',
  arrivalQuery: '',
  checkpointFilter: 'all',
  checkpointQuery: '',
  quickEntrySeq: 0
};

export function persistRunnersAndConfig() {
  safeStorageSet(runnersCacheKeyFor(state.activeRaceId), JSON.stringify(state.runners));
  safeStorageSet(configCacheKeyFor(state.activeRaceId), JSON.stringify(state.raceConfig));
}

export function persistRaces() {
  safeStorageSet(RACES_LIST_KEY, JSON.stringify(state.races));
}

export function persistActiveRaceId(raceId) {
  state.activeRaceId = raceId || DEFAULT_RACE_ID;
  safeStorageSet(ACTIVE_RACE_ID_KEY, state.activeRaceId);
}

export function switchActiveRaceState(newRaceId) {
  const targetId = newRaceId || DEFAULT_RACE_ID;
  persistRunnersAndConfig();
  persistActiveRaceId(targetId);

  const raceMeta = state.races.find(r => r.id === targetId);
  const nextRunners = safeJsonParse(safeStorageGet(runnersCacheKeyFor(targetId)), []).map(normalizeRunner);
  const nextCfg = safeJsonParse(safeStorageGet(configCacheKeyFor(targetId)), {});

  state.runners = nextRunners;
  state.raceConfig = {
    raceName: nextCfg.raceName || (raceMeta ? raceMeta.name : ''),
    raceDate: nextCfg.raceDate || (raceMeta ? raceMeta.date : ''),
    heatStartTimes: nextCfg.heatStartTimes || {},
    lapsEnabled: !!nextCfg.lapsEnabled,
    checkpointName: nextCfg.checkpointName || 'Punto de Control',
    eventStats: nextCfg.eventStats || null
  };
  state.dataRev = safeStorageGet(revCacheKeyFor(targetId)) || '';
  state.arrivalLog = [];
  state.checkpointLog = [];
  state.pendingLocalEdits = {};
  state.arrivalEditOpen = {};
  state.checkpointEditOpen = {};
}

export function removeRaceLocalCache(raceId) {
  if (!raceId || raceId === DEFAULT_RACE_ID) return;
  safeStorageRemove(runnersCacheKeyFor(raceId));
  safeStorageRemove(configCacheKeyFor(raceId));
  safeStorageRemove(revCacheKeyFor(raceId));
  safeStorageRemove(`chip_stopwatch_session_v1_${raceId}`);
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
  const key = revCacheKeyFor(state.activeRaceId);
  if (state.dataRev) safeStorageSet(key, state.dataRev);
  else safeStorageRemove(key);
}

export function persistGasUrl(url) {
  state.gasUrl = url;
  safeStorageSet(GAS_URL_KEY, url);
}

export function persistTimingEnabled(enabled) {
  state.isTimingEnabled = !!enabled;
  safeStorageSet(TIMING_MODULE_KEY, String(state.isTimingEnabled));
}

export function persistCheckpointEnabled(enabled) {
  state.isCheckpointEnabled = !!enabled;
  safeStorageSet(CHECKPOINT_MODULE_KEY, String(state.isCheckpointEnabled));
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
      (op.raceId || DEFAULT_RACE_ID) === state.activeRaceId &&
      (op.action === 'updateStatus' || op.action === 'updateArrival' || op.action === 'quickArrival' || op.action === 'updateCheckpoint' || op.action === 'quickCheckpoint') &&
      op.payload &&
      String(op.payload.bib) === String(bib)
  ).length;
}
