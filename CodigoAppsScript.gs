/**
 * Backend de Control de Carrera (v4 · Cronometraje con centésimas, salidas y alta rápida).
 * 1. Cree un Google Sheet vacío y abra Extensiones > Apps Script.
 * 2. Pegue este archivo, guarde y ejecute setup() una vez.
 * 3. Implemente como Aplicación web: ejecutar como usted y acceso para quienes operarán la carrera.
 *    (Si actualiza una implementación existente: Implementar > Administrar implementaciones > Nueva versión).
 * 4. Pegue la URL /exec en Configuración del sistema.
 */
const TZ = 'America/Panama';
const RUNNERS_SHEET = 'Corredores';
const CONFIG_SHEET = 'Configuracion';
const LOG_SHEET = 'LlegadasLog';
const OPS_SHEET = 'Operaciones';
const REV_PROP_KEY = 'DATA_REV_V4';
const MAX_OPS_ROWS = 2500;
const KEEP_OPS_ROWS = 1500;

const RUNNER_HEADERS = [
  'bib', 'item', 'name', 'surname', 'gender', 'epc', 'country', 'city', 'id_card', 'birthday', 'age',
  'age_group', 'age_group_2', 'phone', 'email', 'team', 'team_index', 'type', 'area', 'status',
  'delivered_at', 'returned_at', 'arrival_time', 'arrival_timestamp', 'net_time', 'version', 'updated_at', 'updated_by'
];
const PARTICIPANT_FIELDS = [
  'item', 'name', 'surname', 'gender', 'epc', 'country', 'city', 'id_card', 'birthday', 'age',
  'age_group', 'age_group_2', 'phone', 'email', 'team', 'team_index', 'type', 'area'
];
const TEXT_RUNNER_COLUMNS = [
  'bib', 'epc', 'id_card', 'birthday', 'phone', 'delivered_at', 'returned_at',
  'arrival_time', 'arrival_timestamp', 'net_time', 'updated_at', 'updated_by'
];
const LOG_HEADERS = ['id', 'bib', 'time', 'recorded_at', 'matched', 'was_official', 'device_id', 'operation_id'];
const OPS_HEADERS = ['operation_id', 'action', 'device_id', 'processed_at'];

function setup() {
  const ss = SpreadsheetApp.getActive();
  const runnersSheet = ensureSheet_(ss, RUNNERS_SHEET, RUNNER_HEADERS, true);
  ensureSheet_(ss, CONFIG_SHEET, ['key', 'value'], true);
  const logSheet = ensureSheet_(ss, LOG_SHEET, LOG_HEADERS, true);
  ensureSheet_(ss, OPS_SHEET, OPS_HEADERS, true);
  applyTextColumnFormats_(runnersSheet, RUNNER_HEADERS, TEXT_RUNNER_COLUMNS);
  applyTextColumnFormats_(logSheet, LOG_HEADERS, ['id', 'bib', 'time', 'recorded_at', 'operation_id']);
  ss.setSpreadsheetTimeZone(TZ);
  if (!getRev_()) bumpRev_();
}

function doGet(e) {
  try {
    const currentRev = getRev_() || bumpRev_();
    const clientRev = e && e.parameter && e.parameter.rev ? String(e.parameter.rev) : '';
    if (clientRev && clientRev === currentRev) {
      return json_({
        ok: true,
        unchanged: true,
        rev: currentRev,
        serverTime: panamaIso_(new Date())
      });
    }

    const ss = SpreadsheetApp.getActive();
    return json_({
      ok: true,
      rev: currentRev,
      serverTime: panamaIso_(new Date()),
      runners: readObjects_(ss, RUNNERS_SHEET),
      config: getConfig_(ss),
      arrivalLog: readRecentLog_(ss, 80)
    });
  } catch (error) {
    return json_({ ok: false, error: error.message });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    const ss = SpreadsheetApp.getActive();
    const data = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (!data.action) throw new Error('Acción requerida');

    if (data.action === 'batchOperations') {
      const batchResult = processBatch_(ss, data.operations || [], data.deviceId || '');
      const rev = batchResult.mutated ? bumpRev_() : getRev_();
      return json_({
        ok: true,
        rev: rev,
        serverTime: panamaIso_(new Date()),
        results: batchResult.results
      });
    }

    if (data.operationId && operationExists_(ss, data.operationId)) {
      return json_({
        ok: true,
        duplicate: true,
        rev: getRev_(),
        serverTime: panamaIso_(new Date())
      });
    }

    const result = route_(ss, data);
    if (data.operationId) recordOperation_(ss, data);
    const rev = (result && result.conflict) ? getRev_() : bumpRev_();
    return json_(Object.assign({ ok: true, rev: rev, serverTime: panamaIso_(new Date()) }, result || {}));
  } catch (error) {
    return json_({ ok: false, error: error.message, serverTime: panamaIso_(new Date()) });
  } finally {
    try { lock.releaseLock(); } catch (_) {}
  }
}

function processBatch_(ss, operations, defaultDeviceId) {
  const results = [];
  let mutated = false;
  for (let i = 0; i < operations.length; i++) {
    const op = operations[i] || {};
    const opId = op.operationId || '';
    try {
      if (!op.action) throw new Error('Acción requerida');
      if (opId && operationExists_(ss, opId)) {
        results.push({ operationId: opId, ok: true, duplicate: true });
        continue;
      }
      const payload = Object.assign({ deviceId: defaultDeviceId }, op);
      const res = route_(ss, payload);
      if (opId) recordOperation_(ss, payload);
      if (!res || !res.conflict) mutated = true;
      results.push({ operationId: opId, ok: true, result: res || {} });
    } catch (err) {
      results.push({ operationId: opId, ok: false, error: err.message });
    }
  }
  return { results: results, mutated: mutated };
}

function route_(ss, data) {
  switch (data.action) {
    case 'mergeRunners': return mergeRunners_(ss, data.runners || [], data.deviceId);
    case 'replaceAll': return mergeRunners_(ss, data.runners || [], data.deviceId);
    case 'upsertRunner': return upsertRunner_(ss, data);
    case 'updateStatus': return updateRunner_(ss, data, ['status', 'delivered_at', 'returned_at']);
    case 'updateArrival': return updateRunner_(ss, data, ['arrival_time', 'arrival_timestamp', 'net_time']);
    case 'syncStopwatchResults': return syncStopwatchResults_(ss, data);
    case 'quickArrival': return quickArrival_(ss, data);
    case 'correctQuickArrival': return correctQuickArrival_(ss, data);
    case 'deleteQuickArrival': return deleteQuickArrival_(ss, data);
    case 'setConfig': return setConfig_(ss, data);
    case 'resetEventStats': return resetEventStats_(ss);
    case 'reset': return reset_(ss);
    default: throw new Error('Acción no reconocida: ' + data.action);
  }
}

function upsertRunner_(ss, data) {
  const raw = data.runner || {};
  const bib = normalizeStr_(raw.bib);
  if (!bib) throw new Error('El número de dorsal es obligatorio');

  const sheet = ensureSheet_(ss, RUNNERS_SHEET, RUNNER_HEADERS, true);
  const values = sheet.getDataRange().getValues();
  const headers = values.length ? values[0] : RUNNER_HEADERS;
  const bibCol = headers.indexOf('bib');
  const versionCol = headers.indexOf('version');
  const updatedAtCol = headers.indexOf('updated_at');
  const updatedByCol = headers.indexOf('updated_by');
  const nowIso = panamaIso_(new Date());
  const originalBib = normalizeStr_(data.originalBib || bib);

  let foundRow = -1;
  for (let row = 1; row < values.length; row++) {
    const rowBib = normalizeStr_(values[row][bibCol]);
    if (rowBib === originalBib) foundRow = row;
    if (originalBib !== bib && rowBib === bib) {
      throw new Error('Ya existe otro corredor con el dorsal ' + bib);
    }
  }

  let created = false;
  let version = 1;

  if (foundRow === -1) {
    if (data.mode === 'edit') throw new Error('Dorsal no encontrado: ' + originalBib);
    const newObj = Object.assign({
      status: 'pendiente',
      delivered_at: '',
      returned_at: '',
      arrival_time: '',
      arrival_timestamp: ''
    }, raw, {
      bib: bib,
      arrival_time: normalizeTimeValue_(raw.arrival_time),
      version: 1,
      updated_at: nowIso,
      updated_by: data.deviceId || ''
    });
    const rowValues = headers.map(function (h) {
      return newObj[h] === undefined || newObj[h] === null ? '' : newObj[h];
    });
    appendFormattedRow_(ss, RUNNERS_SHEET, headers, rowValues, TEXT_RUNNER_COLUMNS);
    created = true;
  } else {
    const rowValues = sanitizeRowForWrite_(headers, values[foundRow]);
    const currentVersion = versionCol >= 0 ? Number(rowValues[versionCol] || 0) : 0;
    version = currentVersion + 1;
    if (bibCol >= 0) rowValues[bibCol] = bib;
    PARTICIPANT_FIELDS.forEach(function (field) {
      if (raw[field] === undefined) return;
      const col = headers.indexOf(field);
      if (col >= 0) rowValues[col] = normalizeStr_(raw[field]);
    });
    if (versionCol >= 0) rowValues[versionCol] = version;
    if (updatedAtCol >= 0) rowValues[updatedAtCol] = nowIso;
    if (updatedByCol >= 0) rowValues[updatedByCol] = data.deviceId || '';
    writeSingleRow_(sheet, foundRow + 1, headers, rowValues, TEXT_RUNNER_COLUMNS);
  }

  // Actualizar contadores del evento si ya existe línea base
  const configMap = readConfigMap_(ss);
  let stats = parseJsonSafe_(configMap.eventStats, null);
  if (stats) {
    if (created) stats.newRegistrations = Number(stats.newRegistrations || 0) + 1;
    else stats.modifications = Number(stats.modifications || 0) + 1;
    configMap.eventStats = JSON.stringify(stats);
    writeConfigMap_(ss, configMap);
  }

  return { created: created, version: version, eventStats: stats };
}

function mergeRunners_(ss, incoming, deviceId) {
  const current = readObjects_(ss, RUNNERS_SHEET);
  const previousCount = current.length;
  const byBib = {};
  const orderedBibs = [];
  current.forEach(function (r) {
    const bib = String(r.bib || '').trim();
    if (!bib) return;
    byBib[bib] = r;
    orderedBibs.push(bib);
  });

  let created = 0;
  let modified = 0;
  const nowIso = panamaIso_(new Date());

  incoming.forEach(function (raw) {
    const bib = String(raw.bib || '').trim();
    if (!bib) return;
    const old = byBib[bib];
    if (!old) {
      byBib[bib] = Object.assign({}, raw, {
        bib: bib,
        status: raw.status || 'pendiente',
        delivered_at: raw.delivered_at || '',
        returned_at: raw.returned_at || '',
        arrival_time: normalizeTimeValue_(raw.arrival_time),
        arrival_timestamp: raw.arrival_timestamp || '',
        version: 1,
        updated_at: nowIso,
        updated_by: deviceId || ''
      });
      orderedBibs.push(bib);
      created++;
      return;
    }

    const changed = PARTICIPANT_FIELDS.some(function (field) {
      return normalizeStr_(raw[field]) !== normalizeStr_(old[field]);
    });
    if (changed) modified++;

    const operational = {
      status: old.status || 'pendiente',
      delivered_at: old.delivered_at || '',
      returned_at: old.returned_at || '',
      arrival_time: normalizeTimeValue_(old.arrival_time),
      arrival_timestamp: old.arrival_timestamp || '',
      net_time: normalizeTimeValue_(old.net_time)
    };
    byBib[bib] = Object.assign({}, old, raw, operational, {
      bib: bib,
      version: Number(old.version || 0) + (changed ? 1 : 0),
      updated_at: changed ? nowIso : (old.updated_at || nowIso),
      updated_by: changed ? (deviceId || '') : (old.updated_by || '')
    });
  });

  const mergedList = orderedBibs.map(function (bib) { return byBib[bib]; });
  writeObjects_(ss, RUNNERS_SHEET, RUNNER_HEADERS, mergedList, TEXT_RUNNER_COLUMNS);

  const configMap = readConfigMap_(ss);
  let stats = parseJsonSafe_(configMap.eventStats, null);
  if (!stats && previousCount === 0) {
    stats = {
      baselineTotal: mergedList.length,
      newRegistrations: 0,
      modifications: 0
    };
  } else {
    if (!stats) {
      stats = {
        baselineTotal: previousCount,
        newRegistrations: 0,
        modifications: 0
      };
    }
    stats.newRegistrations = Number(stats.newRegistrations || 0) + created;
    stats.modifications = Number(stats.modifications || 0) + modified;
  }
  configMap.eventStats = JSON.stringify(stats);
  writeConfigMap_(ss, configMap);

  return {
    created: created,
    updated: modified,
    total: mergedList.length,
    eventStats: stats
  };
}

function updateRunner_(ss, data, fields) {
  const sheet = ss.getSheetByName(RUNNERS_SHEET);
  if (!sheet) throw new Error('Hoja de corredores no encontrada');
  const values = sheet.getDataRange().getValues();
  if (values.length < 2) throw new Error('Sin datos en la hoja');
  const headers = values[0];
  const bibCol = headers.indexOf('bib');
  const versionCol = headers.indexOf('version');
  const updatedAtCol = headers.indexOf('updated_at');
  const updatedByCol = headers.indexOf('updated_by');
  const targetBib = String(data.bib || '').trim();

  for (let row = 1; row < values.length; row++) {
    if (String(values[row][bibCol]).trim() !== targetBib) continue;
    const currentVersion = Number(values[row][versionCol] || 0);
    if (data.expectedVersion !== undefined && data.expectedVersion !== null && Number(data.expectedVersion) !== currentVersion) {
      return {
        conflict: true,
        message: 'El corredor fue modificado por otro dispositivo.',
        runner: rowObject_(headers, values[row])
      };
    }
    const rowValues = sanitizeRowForWrite_(headers, values[row]);
    fields.forEach(function (field) {
      const col = headers.indexOf(field);
      if (col >= 0 && data[field] !== undefined) {
        const val = data[field];
        rowValues[col] = (field === 'arrival_time' || field === 'net_time')
          ? normalizeTimeValue_(val)
          : (val === null ? '' : val);
      }
    });
    if (versionCol >= 0) rowValues[versionCol] = currentVersion + 1;
    if (updatedAtCol >= 0) rowValues[updatedAtCol] = panamaIso_(new Date());
    if (updatedByCol >= 0) rowValues[updatedByCol] = data.deviceId || '';

    writeSingleRow_(sheet, row + 1, headers, rowValues, TEXT_RUNNER_COLUMNS);
    return { version: currentVersion + 1 };
  }
  throw new Error('Dorsal no encontrado: ' + data.bib);
}

function syncStopwatchResults_(ss, data) {
  const entries = Array.isArray(data.entries) ? data.entries : [];
  if (!entries.length) return { updatedCount: 0, synced: [], notFound: [] };

  const sheet = ensureSheet_(ss, RUNNERS_SHEET, RUNNER_HEADERS, true);
  if (sheet.getLastRow() < 2) {
    return {
      updatedCount: 0,
      synced: [],
      notFound: entries.map(function (e) { return normalizeStr_(e.bib); })
    };
  }

  const values = sheet.getDataRange().getValues();
  const headers = values[0];
  const bibCol = headers.indexOf('bib');
  const arrivalCol = headers.indexOf('arrival_time');
  const arrivalTsCol = headers.indexOf('arrival_timestamp');
  const netCol = headers.indexOf('net_time');
  const versionCol = headers.indexOf('version');
  const updatedAtCol = headers.indexOf('updated_at');
  const updatedByCol = headers.indexOf('updated_by');

  const rowByBib = {};
  const rowByNum = {};
  for (let row = 1; row < values.length; row++) {
    const rb = normalizeStr_(values[row][bibCol]);
    if (!rb) continue;
    rowByBib[rb] = row;
    if (/^\d+$/.test(rb)) {
      const numKey = String(parseInt(rb, 10));
      if (rowByNum[numKey] === undefined) rowByNum[numKey] = row;
    }
  }

  const nowIso = panamaIso_(new Date());
  const synced = [];
  const notFound = [];

  entries.forEach(function (entry) {
    const rawBib = normalizeStr_(entry.bib);
    if (!rawBib) return;
    let rowIdx = rowByBib[rawBib];
    if (rowIdx === undefined && /^\d+$/.test(rawBib)) {
      rowIdx = rowByNum[String(parseInt(rawBib, 10))];
    }
    if (rowIdx === undefined) {
      notFound.push(rawBib);
      return;
    }

    const rowValues = sanitizeRowForWrite_(headers, values[rowIdx]);
    if (netCol >= 0) rowValues[netCol] = normalizeTimeValue_(entry.net_time);
    if (arrivalCol >= 0 && entry.arrival_time !== undefined) {
      rowValues[arrivalCol] = normalizeTimeValue_(entry.arrival_time);
    }
    if (arrivalTsCol >= 0 && entry.arrival_timestamp !== undefined) {
      rowValues[arrivalTsCol] = normalizeStr_(entry.arrival_timestamp);
    }
    if (versionCol >= 0) rowValues[versionCol] = Number(rowValues[versionCol] || 0) + 1;
    if (updatedAtCol >= 0) rowValues[updatedAtCol] = nowIso;
    if (updatedByCol >= 0) rowValues[updatedByCol] = data.deviceId || '';

    values[rowIdx] = rowValues;
    writeSingleRow_(sheet, rowIdx + 1, headers, rowValues, TEXT_RUNNER_COLUMNS);
    synced.push(normalizeStr_(rowValues[bibCol]));
  });

  return {
    updatedCount: synced.length,
    synced: synced,
    notFound: notFound
  };
}

function quickArrival_(ss, data) {
  const sheet = ss.getSheetByName(RUNNERS_SHEET);
  const targetBib = String(data.bib || '').trim();
  const timeStr = normalizeTimeValue_(data.time);
  const recordedAt = data.arrival_timestamp || data.clientTime || panamaIso_(new Date());

  let matched = false;
  let wasOfficial = false;
  let existingTime = '';
  let runnerName = '';
  let newVersion = null;

  if (targetBib && sheet && sheet.getLastRow() >= 2) {
    const values = sheet.getDataRange().getValues();
    const headers = values[0];
    const bibCol = headers.indexOf('bib');
    const nameCol = headers.indexOf('name');
    const surnameCol = headers.indexOf('surname');
    const arrivalCol = headers.indexOf('arrival_time');
    const arrivalTsCol = headers.indexOf('arrival_timestamp');
    const versionCol = headers.indexOf('version');
    const updatedAtCol = headers.indexOf('updated_at');
    const updatedByCol = headers.indexOf('updated_by');

    for (let row = 1; row < values.length; row++) {
      if (String(values[row][bibCol]).trim() !== targetBib) continue;
      matched = true;
      existingTime = arrivalCol >= 0 ? normalizeTimeValue_(values[row][arrivalCol]) : '';
      runnerName = [
        nameCol >= 0 ? normalizeStr_(values[row][nameCol]) : '',
        surnameCol >= 0 ? normalizeStr_(values[row][surnameCol]) : ''
      ].filter(Boolean).join(' ');

      if (!existingTime) {
        wasOfficial = true;
        const currentVersion = versionCol >= 0 ? Number(values[row][versionCol] || 0) : 0;
        newVersion = currentVersion + 1;
        const rowValues = sanitizeRowForWrite_(headers, values[row]);
        if (arrivalCol >= 0) rowValues[arrivalCol] = timeStr;
        if (arrivalTsCol >= 0) rowValues[arrivalTsCol] = recordedAt;
        if (versionCol >= 0) rowValues[versionCol] = newVersion;
        if (updatedAtCol >= 0) rowValues[updatedAtCol] = panamaIso_(new Date());
        if (updatedByCol >= 0) rowValues[updatedByCol] = data.deviceId || '';
        writeSingleRow_(sheet, row + 1, headers, rowValues, TEXT_RUNNER_COLUMNS);
      }
      break;
    }
  }

  const id = data.logId || Utilities.getUuid();
  appendFormattedRow_(ss, LOG_SHEET, LOG_HEADERS, [
    id, targetBib, timeStr, recordedAt, matched, wasOfficial, data.deviceId || '', data.operationId || ''
  ], ['id', 'bib', 'time', 'recorded_at', 'operation_id']);

  return {
    id: id,
    matched: matched,
    wasOfficial: wasOfficial,
    existingTime: existingTime,
    runnerName: runnerName,
    version: newVersion
  };
}

function correctQuickArrival_(ss, data) {
  const sheet = ss.getSheetByName(RUNNERS_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return { matched: false, wasOfficial: false };

  const values = sheet.getDataRange().getValues();
  const headers = values[0];
  const bibCol = headers.indexOf('bib');
  const nameCol = headers.indexOf('name');
  const surnameCol = headers.indexOf('surname');
  const arrivalCol = headers.indexOf('arrival_time');
  const arrivalTsCol = headers.indexOf('arrival_timestamp');
  const versionCol = headers.indexOf('version');
  const updatedAtCol = headers.indexOf('updated_at');
  const updatedByCol = headers.indexOf('updated_by');

  const oldBib = String(data.oldBib || '').trim();
  const newBib = String(data.newBib || '').trim();
  const targetTime = normalizeTimeValue_(data.time);
  const nowIso = panamaIso_(new Date());
  const recordedAt = data.recordedAt || data.clientTime || nowIso;

  let oldRowIdx = -1;
  let newRowIdx = -1;
  for (let row = 1; row < values.length; row++) {
    const rowBib = String(values[row][bibCol]).trim();
    if (oldBib && rowBib === oldBib) oldRowIdx = row;
    if (newBib && rowBib === newBib) newRowIdx = row;
  }

  if (newRowIdx === -1) return { matched: false, wasOfficial: false };

  let oldCleared = false;
  if (oldRowIdx !== -1 && oldRowIdx !== newRowIdx && arrivalCol >= 0) {
    const oldArrival = normalizeTimeValue_(values[oldRowIdx][arrivalCol]);
    if (oldArrival && oldArrival === targetTime) {
      const oldRowValues = sanitizeRowForWrite_(headers, values[oldRowIdx]);
      oldRowValues[arrivalCol] = '';
      if (arrivalTsCol >= 0) oldRowValues[arrivalTsCol] = '';
      if (versionCol >= 0) oldRowValues[versionCol] = Number(oldRowValues[versionCol] || 0) + 1;
      if (updatedAtCol >= 0) oldRowValues[updatedAtCol] = nowIso;
      if (updatedByCol >= 0) oldRowValues[updatedByCol] = data.deviceId || '';
      writeSingleRow_(sheet, oldRowIdx + 1, headers, oldRowValues, TEXT_RUNNER_COLUMNS);
      oldCleared = true;
    }
  }

  let wasOfficial = false;
  const newExistingArrival = arrivalCol >= 0 ? normalizeTimeValue_(values[newRowIdx][arrivalCol]) : '';
  if (!newExistingArrival && arrivalCol >= 0) {
    const newRowValues = sanitizeRowForWrite_(headers, values[newRowIdx]);
    newRowValues[arrivalCol] = targetTime;
    if (arrivalTsCol >= 0) newRowValues[arrivalTsCol] = recordedAt;
    if (versionCol >= 0) newRowValues[versionCol] = Number(newRowValues[versionCol] || 0) + 1;
    if (updatedAtCol >= 0) newRowValues[updatedAtCol] = nowIso;
    if (updatedByCol >= 0) newRowValues[updatedByCol] = data.deviceId || '';
    writeSingleRow_(sheet, newRowIdx + 1, headers, newRowValues, TEXT_RUNNER_COLUMNS);
    wasOfficial = true;
  }

  const runnerName = [
    nameCol >= 0 ? normalizeStr_(values[newRowIdx][nameCol]) : '',
    surnameCol >= 0 ? normalizeStr_(values[newRowIdx][surnameCol]) : ''
  ].filter(Boolean).join(' ');

  updateOrAppendLogEntry_(ss, data.logId, {
    id: data.logId || Utilities.getUuid(),
    bib: newBib,
    time: targetTime,
    recorded_at: recordedAt,
    matched: true,
    was_official: wasOfficial,
    device_id: data.deviceId || '',
    operation_id: data.operationId || ''
  });

  return {
    matched: true,
    wasOfficial: wasOfficial,
    oldCleared: oldCleared,
    runnerName: runnerName
  };
}

function deleteQuickArrival_(ss, data) {
  const logId = String(data.logId || '').trim();
  const bib = String(data.bib || '').trim();
  const targetTime = normalizeTimeValue_(data.time);
  let deletedLog = false;
  let clearedRunner = false;

  const logSheet = ss.getSheetByName(LOG_SHEET);
  if (logSheet && logId && logSheet.getLastRow() >= 2) {
    const finder = logSheet.getRange(2, 1, logSheet.getLastRow() - 1, 1)
      .createTextFinder(logId)
      .matchEntireCell(true);
    const cell = finder.findNext();
    if (cell) {
      logSheet.deleteRow(cell.getRow());
      deletedLog = true;
    }
  }

  if (data.clearRunnerArrival && bib && targetTime) {
    const sheet = ss.getSheetByName(RUNNERS_SHEET);
    if (sheet && sheet.getLastRow() >= 2) {
      const values = sheet.getDataRange().getValues();
      const headers = values[0];
      const bibCol = headers.indexOf('bib');
      const arrivalCol = headers.indexOf('arrival_time');
      const arrivalTsCol = headers.indexOf('arrival_timestamp');
      const versionCol = headers.indexOf('version');
      const updatedAtCol = headers.indexOf('updated_at');
      const updatedByCol = headers.indexOf('updated_by');

      for (let row = 1; row < values.length; row++) {
        if (String(values[row][bibCol]).trim() !== bib) continue;
        const currentArrival = arrivalCol >= 0 ? normalizeTimeValue_(values[row][arrivalCol]) : '';
        if (currentArrival === targetTime) {
          const rowValues = sanitizeRowForWrite_(headers, values[row]);
          rowValues[arrivalCol] = '';
          if (arrivalTsCol >= 0) rowValues[arrivalTsCol] = '';
          if (versionCol >= 0) rowValues[versionCol] = Number(rowValues[versionCol] || 0) + 1;
          if (updatedAtCol >= 0) rowValues[updatedAtCol] = panamaIso_(new Date());
          if (updatedByCol >= 0) rowValues[updatedByCol] = data.deviceId || '';
          writeSingleRow_(sheet, row + 1, headers, rowValues, TEXT_RUNNER_COLUMNS);
          clearedRunner = true;
        }
        break;
      }
    }
  }

  return { deletedLog: deletedLog, clearedRunner: clearedRunner };
}

function updateOrAppendLogEntry_(ss, logId, entry) {
  const sheet = ss.getSheetByName(LOG_SHEET);
  if (!sheet) return;
  if (logId && sheet.getLastRow() >= 2) {
    const finder = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1)
      .createTextFinder(String(logId))
      .matchEntireCell(true);
    const cell = finder.findNext();
    if (cell) {
      const rowNum = cell.getRow();
      const rowValues = LOG_HEADERS.map(function (h) { return entry[h] === undefined ? '' : entry[h]; });
      writeSingleRow_(sheet, rowNum, LOG_HEADERS, rowValues, ['id', 'bib', 'time', 'recorded_at', 'operation_id']);
      return;
    }
  }
  appendFormattedRow_(ss, LOG_SHEET, LOG_HEADERS, [
    entry.id, entry.bib, entry.time, entry.recorded_at,
    entry.matched, entry.was_official, entry.device_id, entry.operation_id
  ], ['id', 'bib', 'time', 'recorded_at', 'operation_id']);
}

function readConfigMap_(ss) {
  const rows = readObjects_(ss, CONFIG_SHEET);
  const map = {};
  rows.forEach(function (r) {
    if (r.key) map[String(r.key)] = r.value;
  });
  return map;
}

function writeConfigMap_(ss, map) {
  const rows = Object.keys(map).map(function (k) {
    return { key: k, value: map[k] === undefined || map[k] === null ? '' : String(map[k]) };
  });
  writeObjects_(ss, CONFIG_SHEET, ['key', 'value'], rows, ['key', 'value']);
}

function getConfig_(ss) {
  const map = readConfigMap_(ss);
  const heats = parseJsonSafe_(map.heatStartTimes, {});
  const eventStats = parseJsonSafe_(map.eventStats, null);
  return {
    raceName: map.raceName ? String(map.raceName) : '',
    raceDate: normalizeDateValue_(map.raceDate),
    heatStartTimes: heats || {},
    eventStats: eventStats
  };
}

function setConfig_(ss, data) {
  const map = readConfigMap_(ss);
  if (data.raceName !== undefined) map.raceName = String(data.raceName || '');
  if (data.raceDate !== undefined) map.raceDate = normalizeDateValue_(data.raceDate);
  if (data.heatStartTimes !== undefined) map.heatStartTimes = JSON.stringify(data.heatStartTimes || {});
  writeConfigMap_(ss, map);
  return { config: getConfig_(ss) };
}

function resetEventStats_(ss) {
  const runners = readObjects_(ss, RUNNERS_SHEET);
  const stats = {
    baselineTotal: runners.length,
    newRegistrations: 0,
    modifications: 0
  };
  const map = readConfigMap_(ss);
  map.eventStats = JSON.stringify(stats);
  writeConfigMap_(ss, map);
  return { eventStats: stats };
}

function reset_(ss) {
  writeObjects_(ss, RUNNERS_SHEET, RUNNER_HEADERS, [], TEXT_RUNNER_COLUMNS);
  writeObjects_(ss, LOG_SHEET, LOG_HEADERS, [], ['id', 'bib', 'time', 'recorded_at', 'operation_id']);
  writeObjects_(ss, OPS_SHEET, OPS_HEADERS, [], ['operation_id', 'action', 'device_id', 'processed_at']);
  const map = readConfigMap_(ss);
  delete map.eventStats;
  writeConfigMap_(ss, map);
  return {};
}

function ensureSheet_(ss, name, headers, forceCheckHeaders) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    return sheet;
  }
  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    return sheet;
  }
  if (forceCheckHeaders) {
    const existing = sheet.getRange(1, 1, 1, Math.max(sheet.getLastColumn(), 1)).getValues()[0];
    headers.forEach(function (header) {
      if (existing.indexOf(header) < 0) {
        sheet.getRange(1, sheet.getLastColumn() + 1).setValue(header);
        existing.push(header);
      }
    });
  }
  return sheet;
}

function readObjects_(ss, name) {
  const sheet = ss.getSheetByName(name);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const values = sheet.getDataRange().getValues();
  const headers = values[0];
  return values.slice(1)
    .filter(function (row) { return row.some(function (v) { return v !== ''; }); })
    .map(function (row) { return rowObject_(headers, row); });
}

function readRecentLog_(ss, limit) {
  const sheet = ss.getSheetByName(LOG_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const lastRow = sheet.getLastRow();
  const lastCol = Math.max(sheet.getLastColumn(), LOG_HEADERS.length);
  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  const dataRows = lastRow - 1;
  const count = Math.min(limit, dataRows);
  const startRow = lastRow - count + 1;
  const values = sheet.getRange(startRow, 1, count, lastCol).getValues();
  return values
    .filter(function (row) { return row.some(function (v) { return v !== ''; }); })
    .map(function (row) { return rowObject_(headers, row); })
    .reverse();
}

function rowObject_(headers, row) {
  const obj = {};
  headers.forEach(function (header, index) {
    obj[header] = formatReadCell_(header, row[index]);
  });
  return obj;
}

function formatReadCell_(header, val) {
  if (val === undefined || val === null) return '';
  if (val instanceof Date) {
    if (header === 'arrival_time' || header === 'time') {
      const ms = val.getMilliseconds();
      const base = Utilities.formatDate(val, TZ, 'HH:mm:ss');
      if (ms > 0) {
        const cc = ('0' + Math.floor(ms / 10)).slice(-2);
        return base + '.' + cc;
      }
      return base;
    }
    if (header === 'raceDate' || header === 'birthday') {
      return Utilities.formatDate(val, TZ, 'yyyy-MM-dd');
    }
    return panamaIso_(val);
  }
  if (header === 'arrival_time' || header === 'time' || header === 'net_time') {
    return normalizeTimeValue_(val);
  }
  return val;
}

function sanitizeRowForWrite_(headers, row) {
  return headers.map(function (header, idx) {
    const v = formatReadCell_(header, row[idx]);
    return v === undefined || v === null ? '' : v;
  });
}

function writeSingleRow_(sheet, rowNumber, headers, rowValues, textColumns) {
  const range = sheet.getRange(rowNumber, 1, 1, headers.length);
  if (textColumns && textColumns.length) {
    const formats = [headers.map(function (h) { return textColumns.indexOf(h) >= 0 ? '@' : 'General'; })];
    range.setNumberFormats(formats);
  }
  range.setValues([rowValues]);
}

function writeObjects_(ss, name, headers, objects, textColumns) {
  const sheet = ensureSheet_(ss, name, headers, true);
  sheet.clearContents();
  sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
  if (objects.length) {
    const dataRange = sheet.getRange(2, 1, objects.length, headers.length);
    if (textColumns && textColumns.length) {
      const rowFormat = headers.map(function (h) { return textColumns.indexOf(h) >= 0 ? '@' : 'General'; });
      const formats = objects.map(function () { return rowFormat; });
      dataRange.setNumberFormats(formats);
    }
    const rows = objects.map(function (object) {
      return headers.map(function (header) {
        const val = object[header];
        if (val === undefined || val === null) return '';
        if (header === 'arrival_time' || header === 'time' || header === 'net_time') return normalizeTimeValue_(val);
        return val;
      });
    });
    dataRange.setValues(rows);
  }
}

function appendFormattedRow_(ss, name, headers, rowValues, textColumns) {
  const sheet = ss.getSheetByName(name);
  if (!sheet) return;
  const nextRow = sheet.getLastRow() + 1;
  writeSingleRow_(sheet, nextRow, headers, rowValues, textColumns);
}

function applyTextColumnFormats_(sheet, headers, textColumns) {
  const maxRows = Math.max(sheet.getMaxRows(), 2);
  textColumns.forEach(function (colName) {
    const colIdx = headers.indexOf(colName);
    if (colIdx >= 0) {
      sheet.getRange(2, colIdx + 1, maxRows - 1, 1).setNumberFormat('@');
    }
  });
}

function operationExists_(ss, id) {
  if (!id) return false;
  const sheet = ss.getSheetByName(OPS_SHEET);
  if (!sheet || sheet.getLastRow() < 2) return false;
  const finder = sheet.getRange(2, 1, sheet.getLastRow() - 1, 1)
    .createTextFinder(String(id))
    .matchEntireCell(true);
  return finder.findNext() !== null;
}

function recordOperation_(ss, data) {
  const sheet = ss.getSheetByName(OPS_SHEET);
  if (!sheet) return;
  appendFormattedRow_(ss, OPS_SHEET, OPS_HEADERS, [
    data.operationId, data.action, data.deviceId || '', panamaIso_(new Date())
  ], ['operation_id', 'action', 'device_id', 'processed_at']);
  const totalRows = sheet.getLastRow();
  if (totalRows > MAX_OPS_ROWS) {
    const excess = totalRows - KEEP_OPS_ROWS;
    if (excess > 0) sheet.deleteRows(2, excess);
  }
}

function getRev_() {
  return PropertiesService.getScriptProperties().getProperty(REV_PROP_KEY) || '';
}

function bumpRev_() {
  const next = String(Date.now()) + '-' + Math.floor(Math.random() * 10000);
  PropertiesService.getScriptProperties().setProperty(REV_PROP_KEY, next);
  return next;
}

function normalizeStr_(v) {
  return (v === undefined || v === null) ? '' : String(v).trim();
}

function normalizeTimeValue_(val) {
  if (!val) return '';
  if (val instanceof Date) {
    const ms = val.getMilliseconds();
    const base = Utilities.formatDate(val, TZ, 'HH:mm:ss');
    if (ms > 0) return base + '.' + ('0' + Math.floor(ms / 10)).slice(-2);
    return base;
  }
  const str = String(val).trim();
  const match = str.match(/(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?/);
  if (match) {
    const h = ('0' + match[1]).slice(-2);
    const m = match[2];
    const s = match[3] ? ('0' + match[3]).slice(-2) : '00';
    if (match[4] !== undefined) {
      const frac = match[4].length === 3 ? match[4] : (match[4] + '00').slice(0, 2);
      return h + ':' + m + ':' + s + '.' + frac;
    }
    return h + ':' + m + ':' + s;
  }
  return str;
}

function normalizeDateValue_(val) {
  if (!val) return '';
  if (val instanceof Date) return Utilities.formatDate(val, TZ, 'yyyy-MM-dd');
  const str = String(val).trim();
  const match = str.match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : str;
}

function parseJsonSafe_(str, fallback) {
  if (!str) return fallback;
  try { return JSON.parse(str); } catch (_) { return fallback; }
}

function panamaIso_(date) {
  return Utilities.formatDate(date, TZ, "yyyy-MM-dd'T'HH:mm:ss.SSS'-05:00'");
}

function json_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}
