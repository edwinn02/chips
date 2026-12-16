  /**
  * Backend de Control de Carrera (v5 · Multi-carrera en un solo Google Sheet).
  * 1. Cree un Google Sheet vacío y abra Extensiones > Apps Script.
  * 2. Pegue este archivo, guarde y ejecute setup() una vez.
  * 3. Implemente como Aplicación web: ejecutar como usted y acceso para quienes operarán la carrera.
  *    (Si actualiza una implementación existente: Implementar > Administrar implementaciones > Nueva versión).
  * 4. Pegue la URL /exec en Configuración del sistema.
  */
  const TZ = 'America/Panama';
  const RACES_SHEET = 'Carreras';
  const DEFAULT_RACE_ID = 'default';
  const RUNNERS_SHEET = 'Corredores';
  const CONFIG_SHEET = 'Configuracion';
  const LOG_SHEET = 'LlegadasLog';
  const OPS_SHEET = 'Operaciones';
  const REV_PREFIX = 'DATA_REV_V5_';
  const INDEX_REV_KEY = 'DATA_REV_V5_INDEX';
  const MAX_OPS_ROWS = 2500;
  const KEEP_OPS_ROWS = 1500;

  const RACES_HEADERS = ['id', 'name', 'date', 'created_at', 'runners_sheet', 'config_sheet', 'log_sheet'];
  const RUNNER_HEADERS = [
    'bib', 'item', 'name', 'surname', 'gender', 'epc', 'country', 'city', 'id_card', 'birthday', 'age',
    'age_group', 'age_group_2', 'phone', 'email', 'team', 'team_index', 'type', 'area', 'status',
    'delivered_at', 'returned_at', 'arrival_time', 'arrival_timestamp', 'net_time', 'penalty_sec', 'laps',
    'checkpoint_time', 'checkpoint_timestamp', 'checkpoint_laps', 'version', 'updated_at', 'updated_by'
  ];
  const PARTICIPANT_FIELDS = [
    'item', 'name', 'surname', 'gender', 'epc', 'country', 'city', 'id_card', 'birthday', 'age',
    'age_group', 'age_group_2', 'phone', 'email', 'team', 'team_index', 'type', 'area'
  ];
  const TEXT_RUNNER_COLUMNS = [
    'bib', 'epc', 'id_card', 'birthday', 'phone', 'delivered_at', 'returned_at',
    'arrival_time', 'arrival_timestamp', 'net_time', 'laps',
    'checkpoint_time', 'checkpoint_timestamp', 'checkpoint_laps', 'updated_at', 'updated_by'
  ];
  const LOG_HEADERS = ['id', 'bib', 'time', 'recorded_at', 'matched', 'was_official', 'device_id', 'operation_id', 'point'];
  const OPS_HEADERS = ['operation_id', 'action', 'device_id', 'processed_at'];

  function setup() {
    const ss = SpreadsheetApp.getActive();
    const runnersSheet = ensureSheet_(ss, RUNNERS_SHEET, RUNNER_HEADERS, true);
    ensureSheet_(ss, CONFIG_SHEET, ['key', 'value'], true);
    const logSheet = ensureSheet_(ss, LOG_SHEET, LOG_HEADERS, true);
    ensureSheet_(ss, OPS_SHEET, OPS_HEADERS, true);
    applyTextColumnFormats_(runnersSheet, RUNNER_HEADERS, TEXT_RUNNER_COLUMNS);
    applyTextColumnFormats_(logSheet, LOG_HEADERS, ['id', 'bib', 'time', 'recorded_at', 'operation_id']);
    ensureRacesIndex_(ss);
    ss.setSpreadsheetTimeZone(TZ);
    if (!getRev_(DEFAULT_RACE_ID)) bumpRev_(DEFAULT_RACE_ID);
    if (!getIndexRev_()) bumpIndexRev_();
  }

  function doGet(e) {
    try {
      const raceId = (e && e.parameter && e.parameter.raceId) ? String(e.parameter.raceId).trim() : DEFAULT_RACE_ID;
      const currentRev = getCombinedRev_(raceId);
      const clientRev = e && e.parameter && e.parameter.rev ? String(e.parameter.rev) : '';
      if (clientRev && clientRev === currentRev) {
        return json_({
          ok: true,
          unchanged: true,
          raceId: raceId,
          rev: currentRev,
          serverTime: panamaIso_(new Date())
        });
      }

      const ss = SpreadsheetApp.getActive();
      const races = listRaces_(ss);
      const ctx = resolveRaceCtx_(ss, raceId, races);
      const combinedRev = getCombinedRev_(ctx.id);
      const recentLogs = readRecentLog_(ss, ctx.logSheet, 160);
      const arrivalLog = recentLogs.filter(function (e) { return normalizeStr_(e.point) !== 'checkpoint'; }).slice(0, 80);
      const checkpointLog = recentLogs.filter(function (e) { return normalizeStr_(e.point) === 'checkpoint'; }).slice(0, 80);
      return json_({
        ok: true,
        raceId: ctx.id,
        rev: combinedRev,
        serverTime: panamaIso_(new Date()),
        races: races.map(publicRace_),
        runners: readObjects_(ss, ctx.runnersSheet),
        config: getConfig_(ss, ctx),
        arrivalLog: arrivalLog,
        checkpointLog: checkpointLog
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
        const batchResult = processBatch_(ss, data.operations || [], data.deviceId || '', data.raceId || DEFAULT_RACE_ID);
        const targetRace = data.raceId || DEFAULT_RACE_ID;
        return json_({
          ok: true,
          raceId: targetRace,
          rev: getCombinedRev_(targetRace),
          serverTime: panamaIso_(new Date()),
          results: batchResult.results
        });
      }

      if (data.operationId && operationExists_(ss, data.operationId)) {
        const targetRace = data.raceId || DEFAULT_RACE_ID;
        return json_({
          ok: true,
          duplicate: true,
          raceId: targetRace,
          rev: getCombinedRev_(targetRace),
          serverTime: panamaIso_(new Date())
        });
      }

      // Acciones globales sobre el índice de carreras
      if (data.action === 'createRace' || data.action === 'renameRace' || data.action === 'deleteRace' || data.action === 'listRaces') {
        const raceRes = routeGlobal_(ss, data);
        if (data.operationId) recordOperation_(ss, data);
        if (data.action !== 'listRaces') bumpIndexRev_();
        const activeId = (raceRes && raceRes.race && raceRes.race.id) || data.raceId || DEFAULT_RACE_ID;
        return json_(Object.assign({
          ok: true,
          raceId: activeId,
          rev: getCombinedRev_(activeId),
          serverTime: panamaIso_(new Date())
        }, raceRes || {}));
      }

      const ctx = resolveRaceCtx_(ss, data.raceId || DEFAULT_RACE_ID);
      const result = route_(ss, ctx, data);
      if (data.operationId) recordOperation_(ss, data);
      if (!result || !result.conflict) {
        bumpRev_(ctx.id);
      }
      return json_(Object.assign({
        ok: true,
        raceId: ctx.id,
        rev: getCombinedRev_(ctx.id),
        serverTime: panamaIso_(new Date())
      }, result || {}));
    } catch (error) {
      return json_({ ok: false, error: error.message, serverTime: panamaIso_(new Date()) });
    } finally {
      try { lock.releaseLock(); } catch (_) {}
    }
  }

  function processBatch_(ss, operations, defaultDeviceId, defaultRaceId) {
    const results = [];
    const mutatedRaces = {};
    for (let i = 0; i < operations.length; i++) {
      const op = operations[i] || {};
      const opId = op.operationId || '';
      try {
        if (!op.action) throw new Error('Acción requerida');
        if (opId && operationExists_(ss, opId)) {
          results.push({ operationId: opId, ok: true, duplicate: true });
          continue;
        }
        const payload = Object.assign({ deviceId: defaultDeviceId, raceId: defaultRaceId }, op);
        const ctx = resolveRaceCtx_(ss, payload.raceId || defaultRaceId);
        const res = route_(ss, ctx, payload);
        if (opId) recordOperation_(ss, payload);
        if (!res || !res.conflict) mutatedRaces[ctx.id] = true;
        results.push({ operationId: opId, ok: true, result: res || {} });
      } catch (err) {
        results.push({ operationId: opId, ok: false, error: err.message });
      }
    }
    Object.keys(mutatedRaces).forEach(function (rid) { bumpRev_(rid); });
    return { results: results };
  }

  function routeGlobal_(ss, data) {
    switch (data.action) {
      case 'listRaces':
        return { races: listRaces_(ss).map(publicRace_) };
      case 'createRace':
        return createRace_(ss, data);
      case 'renameRace':
        return renameRace_(ss, data);
      case 'deleteRace':
        return deleteRace_(ss, data);
      default:
        throw new Error('Acción global no reconocida: ' + data.action);
    }
  }

  function route_(ss, ctx, data) {
    switch (data.action) {
      case 'mergeRunners': return mergeRunners_(ss, ctx, data.runners || [], data.deviceId);
      case 'replaceAll': return mergeRunners_(ss, ctx, data.runners || [], data.deviceId);
      case 'upsertRunner': return upsertRunner_(ss, ctx, data);
      case 'updateStatus': return updateRunner_(ss, ctx, data, ['status', 'delivered_at', 'returned_at']);
      case 'updateArrival': return updateRunner_(ss, ctx, data, ['arrival_time', 'arrival_timestamp', 'net_time', 'penalty_sec', 'laps']);
      case 'updateCheckpoint': return updateRunner_(ss, ctx, data, ['checkpoint_time', 'checkpoint_timestamp', 'checkpoint_laps']);
      case 'syncStopwatchResults': return syncStopwatchResults_(ss, ctx, data);
      case 'quickArrival': return quickArrival_(ss, ctx, data);
      case 'correctQuickArrival': return correctQuickArrival_(ss, ctx, data);
      case 'deleteQuickArrival': return deleteQuickArrival_(ss, ctx, data);
      case 'quickCheckpoint': return quickCheckpoint_(ss, ctx, data);
      case 'correctQuickCheckpoint': return correctQuickCheckpoint_(ss, ctx, data);
      case 'deleteQuickCheckpoint': return deleteQuickCheckpoint_(ss, ctx, data);
      case 'setConfig': return setConfig_(ss, ctx, data);
      case 'resetEventStats': return resetEventStats_(ss, ctx);
      case 'reset': return reset_(ss, ctx);
      default: throw new Error('Acción no reconocida: ' + data.action);
    }
  }

  /* ---------- Gestión multi-carrera ---------- */
  function ensureRacesIndex_(ss) {
    const sheet = ensureSheet_(ss, RACES_SHEET, RACES_HEADERS, true);
    if (sheet.getLastRow() < 2) {
      const legacyConfig = readConfigMapBySheet_(ss, CONFIG_SHEET);
      const defaultName = normalizeStr_(legacyConfig.raceName) || 'Carrera principal';
      const defaultDate = normalizeDateValue_(legacyConfig.raceDate);
      appendFormattedRow_(ss, RACES_SHEET, RACES_HEADERS, [
        DEFAULT_RACE_ID, defaultName, defaultDate, panamaIso_(new Date()),
        RUNNERS_SHEET, CONFIG_SHEET, LOG_SHEET
      ], RACES_HEADERS);
    }
    return sheet;
  }

  function listRaces_(ss) {
    ensureRacesIndex_(ss);
    const rows = readObjects_(ss, RACES_SHEET);
    if (!rows.length) {
      return [{
        id: DEFAULT_RACE_ID,
        name: 'Carrera principal',
        date: '',
        created_at: '',
        runners_sheet: RUNNERS_SHEET,
        config_sheet: CONFIG_SHEET,
        log_sheet: LOG_SHEET
      }];
    }
    return rows.map(function (r) {
      return {
        id: normalizeStr_(r.id) || DEFAULT_RACE_ID,
        name: normalizeStr_(r.name) || 'Carrera',
        date: normalizeDateValue_(r.date),
        created_at: normalizeStr_(r.created_at),
        runners_sheet: normalizeStr_(r.runners_sheet) || RUNNERS_SHEET,
        config_sheet: normalizeStr_(r.config_sheet) || CONFIG_SHEET,
        log_sheet: normalizeStr_(r.log_sheet) || LOG_SHEET
      };
    });
  }

  function publicRace_(r) {
    return {
      id: r.id,
      name: r.name,
      date: r.date || '',
      created_at: r.created_at || ''
    };
  }

  function resolveRaceCtx_(ss, raceId, preloadedRaces) {
    const targetId = normalizeStr_(raceId) || DEFAULT_RACE_ID;
    const races = preloadedRaces || listRaces_(ss);
    const found = races.find(function (r) { return r.id === targetId; }) || races[0];
    return {
      id: found.id,
      name: found.name,
      date: found.date || '',
      runnersSheet: found.runners_sheet || RUNNERS_SHEET,
      configSheet: found.config_sheet || CONFIG_SHEET,
      logSheet: found.log_sheet || LOG_SHEET
    };
  }

  function makeUniqueSheetName_(ss, baseName) {
    const clean = String(baseName || 'Carrera')
      .replace(/[\\/?*[\]:]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 75);
    let candidate = clean;
    let seq = 2;
    while (ss.getSheetByName(candidate)) {
      candidate = clean.slice(0, 70) + ' ' + seq++;
    }
    return candidate;
  }

  function createRace_(ss, data) {
    const name = normalizeStr_(data.name);
    if (!name) throw new Error('El nombre de la carrera es obligatorio');
    const date = normalizeDateValue_(data.date);
    const races = listRaces_(ss);
    const id = 'c_' + Date.now().toString(36) + '_' + Math.floor(Math.random() * 1000);

    const label = name.replace(/[\\/?*[\]:]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || ('Carrera ' + (races.length + 1));
    const runnersSheetName = makeUniqueSheetName_(ss, label + ' · Corredores');
    const configSheetName = makeUniqueSheetName_(ss, label + ' · Config');
    const logSheetName = makeUniqueSheetName_(ss, label + ' · Log');

    const rSheet = ensureSheet_(ss, runnersSheetName, RUNNER_HEADERS, true);
    const cSheet = ensureSheet_(ss, configSheetName, ['key', 'value'], true);
    const lSheet = ensureSheet_(ss, logSheetName, LOG_HEADERS, true);
    applyTextColumnFormats_(rSheet, RUNNER_HEADERS, TEXT_RUNNER_COLUMNS);
    applyTextColumnFormats_(lSheet, LOG_HEADERS, ['id', 'bib', 'time', 'recorded_at', 'operation_id']);

    writeConfigMapBySheet_(ss, configSheetName, {
      raceName: name,
      raceDate: date,
      heatStartTimes: '{}'
    });

    const createdAt = panamaIso_(new Date());
    appendFormattedRow_(ss, RACES_SHEET, RACES_HEADERS, [
      id, name, date, createdAt, runnersSheetName, configSheetName, logSheetName
    ], RACES_HEADERS);
    bumpRev_(id);

    const updatedRaces = listRaces_(ss).map(publicRace_);
    return {
      race: { id: id, name: name, date: date, created_at: createdAt },
      races: updatedRaces
    };
  }

  function updateRaceIndexMeta_(ss, raceId, name, date) {
    const sheet = ensureRacesIndex_(ss);
    if (sheet.getLastRow() < 2) return;
    const values = sheet.getDataRange().getValues();
    const headers = values[0];
    const idCol = headers.indexOf('id');
    const nameCol = headers.indexOf('name');
    const dateCol = headers.indexOf('date');
    for (let row = 1; row < values.length; row++) {
      if (normalizeStr_(values[row][idCol]) !== raceId) continue;
      const rowValues = sanitizeRowForWrite_(headers, values[row]);
      if (name !== undefined && name !== '' && nameCol >= 0) rowValues[nameCol] = name;
      if (date !== undefined && dateCol >= 0) rowValues[dateCol] = date;
      writeSingleRow_(sheet, row + 1, headers, rowValues, RACES_HEADERS);
      bumpIndexRev_();
      break;
    }
  }

  function renameRace_(ss, data) {
    const raceId = normalizeStr_(data.raceId);
    const name = normalizeStr_(data.name);
    if (!raceId || !name) throw new Error('ID y nombre de carrera requeridos');
    const date = data.date !== undefined ? normalizeDateValue_(data.date) : undefined;
    updateRaceIndexMeta_(ss, raceId, name, date);
    const ctx = resolveRaceCtx_(ss, raceId);
    const map = readConfigMapBySheet_(ss, ctx.configSheet);
    map.raceName = name;
    if (date !== undefined) map.raceDate = date;
    writeConfigMapBySheet_(ss, ctx.configSheet, map);
    bumpRev_(raceId);
    return { races: listRaces_(ss).map(publicRace_) };
  }

  function deleteRace_(ss, data) {
    const raceId = normalizeStr_(data.raceId);
    if (!raceId) throw new Error('ID de carrera requerido');
    if (raceId === DEFAULT_RACE_ID) throw new Error('La carrera principal no se puede eliminar; usa "Borrar base" si deseas vaciarla.');

    const races = listRaces_(ss);
    const target = races.find(function (r) { return r.id === raceId; });
    if (!target) throw new Error('Carrera no encontrada');

    [target.runners_sheet, target.config_sheet, target.log_sheet].forEach(function (sheetName) {
      if (!sheetName) return;
      if (sheetName === RUNNERS_SHEET || sheetName === CONFIG_SHEET || sheetName === LOG_SHEET || sheetName === RACES_SHEET || sheetName === OPS_SHEET) {
        return;
      }
      const sh = ss.getSheetByName(sheetName);
      if (sh) ss.deleteSheet(sh);
    });

    const indexSheet = ensureRacesIndex_(ss);
    const values = indexSheet.getDataRange().getValues();
    const idCol = values[0].indexOf('id');
    for (let row = 1; row < values.length; row++) {
      if (normalizeStr_(values[row][idCol]) === raceId) {
        indexSheet.deleteRow(row + 1);
        break;
      }
    }
    return { deleted: raceId, races: listRaces_(ss).map(publicRace_) };
  }

  /* ---------- Operaciones por carrera ---------- */
  function upsertRunner_(ss, ctx, data) {
    const raw = data.runner || {};
    const bib = normalizeStr_(raw.bib);
    if (!bib) throw new Error('El número de dorsal es obligatorio');

    const sheet = ensureSheet_(ss, ctx.runnersSheet, RUNNER_HEADERS, true);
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
        arrival_timestamp: '',
        net_time: ''
      }, raw, {
        bib: bib,
        arrival_time: normalizeTimeValue_(raw.arrival_time),
        net_time: normalizeTimeValue_(raw.net_time),
        version: 1,
        updated_at: nowIso,
        updated_by: data.deviceId || ''
      });
      const rowValues = headers.map(function (h) {
        return newObj[h] === undefined || newObj[h] === null ? '' : newObj[h];
      });
      appendFormattedRow_(ss, ctx.runnersSheet, headers, rowValues, TEXT_RUNNER_COLUMNS);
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

    const configMap = readConfigMapBySheet_(ss, ctx.configSheet);
    let stats = parseJsonSafe_(configMap.eventStats, null);
    if (stats) {
      if (created) stats.newRegistrations = Number(stats.newRegistrations || 0) + 1;
      else stats.modifications = Number(stats.modifications || 0) + 1;
      configMap.eventStats = JSON.stringify(stats);
      writeConfigMapBySheet_(ss, ctx.configSheet, configMap);
    }

    return { created: created, version: version, eventStats: stats };
  }

  function mergeRunners_(ss, ctx, incoming, deviceId) {
    const current = readObjects_(ss, ctx.runnersSheet);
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
          net_time: normalizeTimeValue_(raw.net_time),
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
        net_time: normalizeTimeValue_(old.net_time),
        penalty_sec: Number(old.penalty_sec || 0),
        laps: old.laps ? (typeof old.laps === 'string' ? old.laps : JSON.stringify(old.laps)) : '',
        checkpoint_time: normalizeTimeValue_(old.checkpoint_time),
        checkpoint_timestamp: old.checkpoint_timestamp || '',
        checkpoint_laps: old.checkpoint_laps ? (typeof old.checkpoint_laps === 'string' ? old.checkpoint_laps : JSON.stringify(old.checkpoint_laps)) : ''
      };
      byBib[bib] = Object.assign({}, old, raw, operational, {
        bib: bib,
        version: Number(old.version || 0) + (changed ? 1 : 0),
        updated_at: changed ? nowIso : (old.updated_at || nowIso),
        updated_by: changed ? (deviceId || '') : (old.updated_by || '')
      });
    });

    const mergedList = orderedBibs.map(function (bib) { return byBib[bib]; });
    writeObjects_(ss, ctx.runnersSheet, RUNNER_HEADERS, mergedList, TEXT_RUNNER_COLUMNS);

    const configMap = readConfigMapBySheet_(ss, ctx.configSheet);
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
    writeConfigMapBySheet_(ss, ctx.configSheet, configMap);

    return {
      created: created,
      updated: modified,
      total: mergedList.length,
      eventStats: stats
    };
  }

  function updateRunner_(ss, ctx, data, fields) {
    const sheet = ensureSheet_(ss, ctx.runnersSheet, RUNNER_HEADERS, true);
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
          if (field === 'arrival_time' || field === 'net_time' || field === 'checkpoint_time') {
            rowValues[col] = normalizeTimeValue_(val);
          } else if (field === 'laps' || field === 'checkpoint_laps') {
            rowValues[col] = Array.isArray(val) ? JSON.stringify(val) : (val === null ? '' : String(val));
          } else {
            rowValues[col] = val === null ? '' : val;
          }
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

  function syncStopwatchResults_(ss, ctx, data) {
    const entries = Array.isArray(data.entries) ? data.entries : [];
    if (!entries.length) return { updatedCount: 0, synced: [], notFound: [] };

    const sheet = ensureSheet_(ss, ctx.runnersSheet, RUNNER_HEADERS, true);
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
    const penCol = headers.indexOf('penalty_sec');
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
      if (penCol >= 0 && entry.penalty_sec !== undefined) rowValues[penCol] = Number(entry.penalty_sec || 0);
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

  function parseLapsCell_(raw, fallbackArrival, fallbackTs) {
    let list = [];
    if (raw) {
      if (Array.isArray(raw)) list = raw;
      else {
        const parsed = parseJsonSafe_(String(raw), []);
        if (Array.isArray(parsed)) list = parsed;
      }
    }
    const normalized = list
      .filter(function (x) { return x && x.time; })
      .map(function (x) {
        return {
          time: normalizeTimeValue_(x.time),
          timestamp: normalizeStr_(x.timestamp)
        };
      });
    if (!normalized.length && fallbackArrival) {
      normalized.push({
        time: normalizeTimeValue_(fallbackArrival),
        timestamp: normalizeStr_(fallbackTs)
      });
    }
    return normalized;
  }

  function timeToMsGas_(timeStr) {
    const clean = normalizeTimeValue_(timeStr);
    const m = clean.match(/^(\d{2}):(\d{2}):(\d{2})(?:\.(\d{2,3}))?$/);
    if (!m) return null;
    const frac = m[4] ? (m[4].length === 3 ? Number(m[4]) : Number(m[4]) * 10) : 0;
    return ((Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000) + frac;
  }

  function quickArrival_(ss, ctx, data) {
    const sheet = ensureSheet_(ss, ctx.runnersSheet, RUNNER_HEADERS, true);
    const targetBib = String(data.bib || '').trim();
    const timeStr = normalizeTimeValue_(data.time);
    const recordedAt = data.arrival_timestamp || data.clientTime || panamaIso_(new Date());
    const cfg = getConfig_(ss, ctx);
    const lapsMode = data.lapsMode === true || cfg.lapsEnabled === true;

    let matched = false;
    let wasOfficial = false;
    let existingTime = '';
    let runnerName = '';
    let newVersion = null;
    let lapNumber = 0;
    let updatedLaps = null;
    let tooSoon = false;

    if (targetBib && sheet && sheet.getLastRow() >= 2) {
      const values = sheet.getDataRange().getValues();
      const headers = values[0];
      const bibCol = headers.indexOf('bib');
      const nameCol = headers.indexOf('name');
      const surnameCol = headers.indexOf('surname');
      const arrivalCol = headers.indexOf('arrival_time');
      const arrivalTsCol = headers.indexOf('arrival_timestamp');
      const netCol = headers.indexOf('net_time');
      const lapsCol = headers.indexOf('laps');
      const versionCol = headers.indexOf('version');
      const updatedAtCol = headers.indexOf('updated_at');
      const updatedByCol = headers.indexOf('updated_by');

      for (let row = 1; row < values.length; row++) {
        if (String(values[row][bibCol]).trim() !== targetBib) continue;
        matched = true;
        existingTime = arrivalCol >= 0 ? normalizeTimeValue_(values[row][arrivalCol]) : '';
        const existingTs = arrivalTsCol >= 0 ? normalizeStr_(values[row][arrivalTsCol]) : '';
        runnerName = [
          nameCol >= 0 ? normalizeStr_(values[row][nameCol]) : '',
          surnameCol >= 0 ? normalizeStr_(values[row][surnameCol]) : ''
        ].filter(Boolean).join(' ');

        if (lapsMode) {
          const currentLaps = parseLapsCell_(lapsCol >= 0 ? values[row][lapsCol] : '', existingTime, existingTs);
          const lastLap = currentLaps.length ? currentLaps[currentLaps.length - 1] : null;
          if (lastLap) {
            const prevMs = timeToMsGas_(lastLap.time);
            const nextMs = timeToMsGas_(timeStr);
            if (prevMs !== null && nextMs !== null && Math.abs(nextMs - prevMs) < 8000) {
              tooSoon = true;
              lapNumber = currentLaps.length;
              updatedLaps = currentLaps;
              break;
            }
          }
          currentLaps.push({ time: timeStr, timestamp: recordedAt });
          lapNumber = currentLaps.length;
          updatedLaps = currentLaps;
          wasOfficial = true;

          const currentVersion = versionCol >= 0 ? Number(values[row][versionCol] || 0) : 0;
          newVersion = currentVersion + 1;
          const rowValues = sanitizeRowForWrite_(headers, values[row]);
          if (arrivalCol >= 0) rowValues[arrivalCol] = timeStr;
          if (arrivalTsCol >= 0) rowValues[arrivalTsCol] = recordedAt;
          if (netCol >= 0) rowValues[netCol] = '';
          if (lapsCol >= 0) rowValues[lapsCol] = JSON.stringify(currentLaps);
          if (versionCol >= 0) rowValues[versionCol] = newVersion;
          if (updatedAtCol >= 0) rowValues[updatedAtCol] = panamaIso_(new Date());
          if (updatedByCol >= 0) rowValues[updatedByCol] = data.deviceId || '';
          writeSingleRow_(sheet, row + 1, headers, rowValues, TEXT_RUNNER_COLUMNS);
        } else if (!existingTime) {
          wasOfficial = true;
          lapNumber = 1;
          const currentVersion = versionCol >= 0 ? Number(values[row][versionCol] || 0) : 0;
          newVersion = currentVersion + 1;
          const rowValues = sanitizeRowForWrite_(headers, values[row]);
          if (arrivalCol >= 0) rowValues[arrivalCol] = timeStr;
          if (arrivalTsCol >= 0) rowValues[arrivalTsCol] = recordedAt;
          if (lapsCol >= 0) rowValues[lapsCol] = JSON.stringify([{ time: timeStr, timestamp: recordedAt }]);
          if (versionCol >= 0) rowValues[versionCol] = newVersion;
          if (updatedAtCol >= 0) rowValues[updatedAtCol] = panamaIso_(new Date());
          if (updatedByCol >= 0) rowValues[updatedByCol] = data.deviceId || '';
          writeSingleRow_(sheet, row + 1, headers, rowValues, TEXT_RUNNER_COLUMNS);
        }
        break;
      }
    }

    const id = data.logId || Utilities.getUuid();
    ensureSheet_(ss, ctx.logSheet, LOG_HEADERS, true);
    appendFormattedRow_(ss, ctx.logSheet, LOG_HEADERS, [
      id, targetBib, timeStr, recordedAt, matched, wasOfficial, data.deviceId || '', data.operationId || '', 'finish'
    ], ['id', 'bib', 'time', 'recorded_at', 'operation_id', 'point']);

    return {
      id: id,
      matched: matched,
      wasOfficial: wasOfficial,
      tooSoon: tooSoon,
      lapNumber: lapNumber,
      laps: updatedLaps,
      existingTime: existingTime,
      runnerName: runnerName,
      version: newVersion
    };
  }

  function correctQuickArrival_(ss, ctx, data) {
    const sheet = ss.getSheetByName(ctx.runnersSheet);
    if (!sheet || sheet.getLastRow() < 2) return { matched: false, wasOfficial: false };

    const values = sheet.getDataRange().getValues();
    const headers = values[0];
    const bibCol = headers.indexOf('bib');
    const nameCol = headers.indexOf('name');
    const surnameCol = headers.indexOf('surname');
    const arrivalCol = headers.indexOf('arrival_time');
    const arrivalTsCol = headers.indexOf('arrival_timestamp');
    const netCol = headers.indexOf('net_time');
    const lapsCol = headers.indexOf('laps');
    const versionCol = headers.indexOf('version');
    const updatedAtCol = headers.indexOf('updated_at');
    const updatedByCol = headers.indexOf('updated_by');
    const cfg = getConfig_(ss, ctx);
    const lapsMode = data.lapsMode === true || cfg.lapsEnabled === true;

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
      const oldTs = arrivalTsCol >= 0 ? normalizeStr_(values[oldRowIdx][arrivalTsCol]) : '';
      const oldLaps = parseLapsCell_(lapsCol >= 0 ? values[oldRowIdx][lapsCol] : '', oldArrival, oldTs);
      const filteredOldLaps = oldLaps.filter(function (l) { return l.time !== targetTime; });
      if (filteredOldLaps.length !== oldLaps.length || (oldArrival && oldArrival === targetTime)) {
        const oldRowValues = sanitizeRowForWrite_(headers, values[oldRowIdx]);
        const lastRemaining = filteredOldLaps.length ? filteredOldLaps[filteredOldLaps.length - 1] : null;
        oldRowValues[arrivalCol] = lastRemaining ? lastRemaining.time : '';
        if (arrivalTsCol >= 0) oldRowValues[arrivalTsCol] = lastRemaining ? lastRemaining.timestamp : '';
        if (lapsCol >= 0) oldRowValues[lapsCol] = filteredOldLaps.length ? JSON.stringify(filteredOldLaps) : '';
        if (versionCol >= 0) oldRowValues[versionCol] = Number(oldRowValues[versionCol] || 0) + 1;
        if (updatedAtCol >= 0) oldRowValues[updatedAtCol] = nowIso;
        if (updatedByCol >= 0) oldRowValues[updatedByCol] = data.deviceId || '';
        writeSingleRow_(sheet, oldRowIdx + 1, headers, oldRowValues, TEXT_RUNNER_COLUMNS);
        oldCleared = true;
      }
    }

    let wasOfficial = false;
    let lapNumber = 0;
    const newExistingArrival = arrivalCol >= 0 ? normalizeTimeValue_(values[newRowIdx][arrivalCol]) : '';
    const newExistingTs = arrivalTsCol >= 0 ? normalizeStr_(values[newRowIdx][arrivalTsCol]) : '';
    if (lapsMode && arrivalCol >= 0) {
      const newLaps = parseLapsCell_(lapsCol >= 0 ? values[newRowIdx][lapsCol] : '', newExistingArrival, newExistingTs);
      newLaps.push({ time: targetTime, timestamp: recordedAt });
      newLaps.sort(function (a, b) { return (a.timestamp || a.time).localeCompare(b.timestamp || b.time); });
      const latest = newLaps[newLaps.length - 1];
      const newRowValues = sanitizeRowForWrite_(headers, values[newRowIdx]);
      newRowValues[arrivalCol] = latest.time;
      if (arrivalTsCol >= 0) newRowValues[arrivalTsCol] = latest.timestamp;
      if (lapsCol >= 0) newRowValues[lapsCol] = JSON.stringify(newLaps);
      if (versionCol >= 0) newRowValues[versionCol] = Number(newRowValues[versionCol] || 0) + 1;
      if (updatedAtCol >= 0) newRowValues[updatedAtCol] = nowIso;
      if (updatedByCol >= 0) newRowValues[updatedByCol] = data.deviceId || '';
      writeSingleRow_(sheet, newRowIdx + 1, headers, newRowValues, TEXT_RUNNER_COLUMNS);
      wasOfficial = true;
      lapNumber = newLaps.length;
    } else if (!newExistingArrival && arrivalCol >= 0) {
      const newRowValues = sanitizeRowForWrite_(headers, values[newRowIdx]);
      newRowValues[arrivalCol] = targetTime;
      if (arrivalTsCol >= 0) newRowValues[arrivalTsCol] = recordedAt;
      if (lapsCol >= 0) newRowValues[lapsCol] = JSON.stringify([{ time: targetTime, timestamp: recordedAt }]);
      if (versionCol >= 0) newRowValues[versionCol] = Number(newRowValues[versionCol] || 0) + 1;
      if (updatedAtCol >= 0) newRowValues[updatedAtCol] = nowIso;
      if (updatedByCol >= 0) newRowValues[updatedByCol] = data.deviceId || '';
      writeSingleRow_(sheet, newRowIdx + 1, headers, newRowValues, TEXT_RUNNER_COLUMNS);
      wasOfficial = true;
      lapNumber = 1;
    }

    const runnerName = [
      nameCol >= 0 ? normalizeStr_(values[newRowIdx][nameCol]) : '',
      surnameCol >= 0 ? normalizeStr_(values[newRowIdx][surnameCol]) : ''
    ].filter(Boolean).join(' ');

    updateOrAppendLogEntry_(ss, ctx.logSheet, data.logId, {
      id: data.logId || Utilities.getUuid(),
      bib: newBib,
      time: targetTime,
      recorded_at: recordedAt,
      matched: true,
      was_official: wasOfficial,
      device_id: data.deviceId || '',
      operation_id: data.operationId || '',
      point: 'finish'
    });

    return {
      matched: true,
      wasOfficial: wasOfficial,
      lapNumber: lapNumber,
      oldCleared: oldCleared,
      runnerName: runnerName
    };
  }

  function deleteQuickArrival_(ss, ctx, data) {
    const logId = String(data.logId || '').trim();
    const bib = String(data.bib || '').trim();
    const targetTime = normalizeTimeValue_(data.time);
    let deletedLog = false;
    let clearedRunner = false;

    const logSheet = ss.getSheetByName(ctx.logSheet);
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
      const sheet = ss.getSheetByName(ctx.runnersSheet);
      if (sheet && sheet.getLastRow() >= 2) {
        const values = sheet.getDataRange().getValues();
        const headers = values[0];
        const bibCol = headers.indexOf('bib');
        const arrivalCol = headers.indexOf('arrival_time');
        const arrivalTsCol = headers.indexOf('arrival_timestamp');
        const lapsCol = headers.indexOf('laps');
        const versionCol = headers.indexOf('version');
        const updatedAtCol = headers.indexOf('updated_at');
        const updatedByCol = headers.indexOf('updated_by');

        for (let row = 1; row < values.length; row++) {
          if (String(values[row][bibCol]).trim() !== bib) continue;
          const currentArrival = arrivalCol >= 0 ? normalizeTimeValue_(values[row][arrivalCol]) : '';
          const currentTs = arrivalTsCol >= 0 ? normalizeStr_(values[row][arrivalTsCol]) : '';
          const laps = parseLapsCell_(lapsCol >= 0 ? values[row][lapsCol] : '', currentArrival, currentTs);
          const filtered = laps.filter(function (l) { return l.time !== targetTime; });
          if (filtered.length !== laps.length || currentArrival === targetTime) {
            const rowValues = sanitizeRowForWrite_(headers, values[row]);
            const lastRemaining = filtered.length ? filtered[filtered.length - 1] : null;
            rowValues[arrivalCol] = lastRemaining ? lastRemaining.time : '';
            if (arrivalTsCol >= 0) rowValues[arrivalTsCol] = lastRemaining ? lastRemaining.timestamp : '';
            if (lapsCol >= 0) rowValues[lapsCol] = filtered.length ? JSON.stringify(filtered) : '';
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

  function findRowByBibGas_(values, bibCol, targetBib) {
    const clean = String(targetBib || '').trim();
    if (!clean) return -1;
    let numFallback = -1;
    const isNum = /^\d+$/.test(clean);
    const asNum = isNum ? String(parseInt(clean, 10)) : '';
    for (let row = 1; row < values.length; row++) {
      const rb = String(values[row][bibCol]).trim();
      if (rb === clean) return row;
      if (isNum && numFallback === -1 && /^\d+$/.test(rb) && String(parseInt(rb, 10)) === asNum) {
        numFallback = row;
      }
    }
    return numFallback;
  }

  function quickCheckpoint_(ss, ctx, data) {
    const sheet = ensureSheet_(ss, ctx.runnersSheet, RUNNER_HEADERS, true);
    const targetBib = String(data.bib || '').trim();
    const timeStr = normalizeTimeValue_(data.time);
    const recordedAt = data.checkpoint_timestamp || data.clientTime || panamaIso_(new Date());
    const cfg = getConfig_(ss, ctx);
    const lapsMode = data.lapsMode === true || cfg.lapsEnabled === true;

    let matched = false;
    let wasOfficial = false;
    let existingTime = '';
    let runnerName = '';
    let newVersion = null;
    let lapNumber = 0;
    let updatedLaps = null;
    let tooSoon = false;
    let matchedBib = targetBib;

    if (targetBib && sheet && sheet.getLastRow() >= 2) {
      const values = sheet.getDataRange().getValues();
      const headers = values[0];
      const bibCol = headers.indexOf('bib');
      const nameCol = headers.indexOf('name');
      const surnameCol = headers.indexOf('surname');
      const cpCol = headers.indexOf('checkpoint_time');
      const cpTsCol = headers.indexOf('checkpoint_timestamp');
      const cpLapsCol = headers.indexOf('checkpoint_laps');
      const versionCol = headers.indexOf('version');
      const updatedAtCol = headers.indexOf('updated_at');
      const updatedByCol = headers.indexOf('updated_by');

      const row = findRowByBibGas_(values, bibCol, targetBib);
      if (row !== -1) {
        matched = true;
        matchedBib = normalizeStr_(values[row][bibCol]) || targetBib;
        existingTime = cpCol >= 0 ? normalizeTimeValue_(values[row][cpCol]) : '';
        const existingTs = cpTsCol >= 0 ? normalizeStr_(values[row][cpTsCol]) : '';
        runnerName = [
          nameCol >= 0 ? normalizeStr_(values[row][nameCol]) : '',
          surnameCol >= 0 ? normalizeStr_(values[row][surnameCol]) : ''
        ].filter(Boolean).join(' ');

        if (lapsMode) {
          const currentLaps = parseLapsCell_(cpLapsCol >= 0 ? values[row][cpLapsCol] : '', existingTime, existingTs);
          const lastLap = currentLaps.length ? currentLaps[currentLaps.length - 1] : null;
          if (lastLap) {
            const prevMs = timeToMsGas_(lastLap.time);
            const nextMs = timeToMsGas_(timeStr);
            if (prevMs !== null && nextMs !== null && Math.abs(nextMs - prevMs) < 8000) {
              tooSoon = true;
              lapNumber = currentLaps.length;
              updatedLaps = currentLaps;
            }
          }
          if (!tooSoon) {
            currentLaps.push({ time: timeStr, timestamp: recordedAt });
            lapNumber = currentLaps.length;
            updatedLaps = currentLaps;
            wasOfficial = true;

            const currentVersion = versionCol >= 0 ? Number(values[row][versionCol] || 0) : 0;
            newVersion = currentVersion + 1;
            const rowValues = sanitizeRowForWrite_(headers, values[row]);
            if (cpCol >= 0) rowValues[cpCol] = timeStr;
            if (cpTsCol >= 0) rowValues[cpTsCol] = recordedAt;
            if (cpLapsCol >= 0) rowValues[cpLapsCol] = JSON.stringify(currentLaps);
            if (versionCol >= 0) rowValues[versionCol] = newVersion;
            if (updatedAtCol >= 0) rowValues[updatedAtCol] = panamaIso_(new Date());
            if (updatedByCol >= 0) rowValues[updatedByCol] = data.deviceId || '';
            writeSingleRow_(sheet, row + 1, headers, rowValues, TEXT_RUNNER_COLUMNS);
          }
        } else if (!existingTime) {
          wasOfficial = true;
          lapNumber = 1;
          updatedLaps = [{ time: timeStr, timestamp: recordedAt }];
          const currentVersion = versionCol >= 0 ? Number(values[row][versionCol] || 0) : 0;
          newVersion = currentVersion + 1;
          const rowValues = sanitizeRowForWrite_(headers, values[row]);
          if (cpCol >= 0) rowValues[cpCol] = timeStr;
          if (cpTsCol >= 0) rowValues[cpTsCol] = recordedAt;
          if (cpLapsCol >= 0) rowValues[cpLapsCol] = JSON.stringify(updatedLaps);
          if (versionCol >= 0) rowValues[versionCol] = newVersion;
          if (updatedAtCol >= 0) rowValues[updatedAtCol] = panamaIso_(new Date());
          if (updatedByCol >= 0) rowValues[updatedByCol] = data.deviceId || '';
          writeSingleRow_(sheet, row + 1, headers, rowValues, TEXT_RUNNER_COLUMNS);
        }
      }
    }

    const id = data.logId || Utilities.getUuid();
    ensureSheet_(ss, ctx.logSheet, LOG_HEADERS, true);
    appendFormattedRow_(ss, ctx.logSheet, LOG_HEADERS, [
      id, matchedBib, timeStr, recordedAt, matched, wasOfficial, data.deviceId || '', data.operationId || '', 'checkpoint'
    ], ['id', 'bib', 'time', 'recorded_at', 'operation_id', 'point']);

    return {
      id: id,
      matched: matched,
      wasOfficial: wasOfficial,
      tooSoon: tooSoon,
      lapNumber: lapNumber,
      laps: updatedLaps,
      existingTime: existingTime,
      runnerName: runnerName,
      version: newVersion
    };
  }

  function correctQuickCheckpoint_(ss, ctx, data) {
    const sheet = ensureSheet_(ss, ctx.runnersSheet, RUNNER_HEADERS, true);
    if (!sheet || sheet.getLastRow() < 2) return { matched: false, wasOfficial: false };

    const values = sheet.getDataRange().getValues();
    const headers = values[0];
    const bibCol = headers.indexOf('bib');
    const nameCol = headers.indexOf('name');
    const surnameCol = headers.indexOf('surname');
    const cpCol = headers.indexOf('checkpoint_time');
    const cpTsCol = headers.indexOf('checkpoint_timestamp');
    const cpLapsCol = headers.indexOf('checkpoint_laps');
    const versionCol = headers.indexOf('version');
    const updatedAtCol = headers.indexOf('updated_at');
    const updatedByCol = headers.indexOf('updated_by');
    const cfg = getConfig_(ss, ctx);
    const lapsMode = data.lapsMode === true || cfg.lapsEnabled === true;

    const oldBib = String(data.oldBib || '').trim();
    const newBib = String(data.newBib || '').trim();
    const targetTime = normalizeTimeValue_(data.time);
    const nowIso = panamaIso_(new Date());
    const recordedAt = data.recordedAt || data.clientTime || nowIso;

    const oldRowIdx = oldBib ? findRowByBibGas_(values, bibCol, oldBib) : -1;
    const newRowIdx = newBib ? findRowByBibGas_(values, bibCol, newBib) : -1;
    if (newRowIdx === -1) return { matched: false, wasOfficial: false };

    let oldCleared = false;
    if (oldRowIdx !== -1 && oldRowIdx !== newRowIdx && cpCol >= 0) {
      const oldTime = normalizeTimeValue_(values[oldRowIdx][cpCol]);
      const oldTs = cpTsCol >= 0 ? normalizeStr_(values[oldRowIdx][cpTsCol]) : '';
      const oldLaps = parseLapsCell_(cpLapsCol >= 0 ? values[oldRowIdx][cpLapsCol] : '', oldTime, oldTs);
      const filteredOld = oldLaps.filter(function (l) { return l.time !== targetTime; });
      if (filteredOld.length !== oldLaps.length || (oldTime && oldTime === targetTime)) {
        const oldRowValues = sanitizeRowForWrite_(headers, values[oldRowIdx]);
        const lastRem = filteredOld.length ? filteredOld[filteredOld.length - 1] : null;
        oldRowValues[cpCol] = lastRem ? lastRem.time : '';
        if (cpTsCol >= 0) oldRowValues[cpTsCol] = lastRem ? lastRem.timestamp : '';
        if (cpLapsCol >= 0) oldRowValues[cpLapsCol] = filteredOld.length ? JSON.stringify(filteredOld) : '';
        if (versionCol >= 0) oldRowValues[versionCol] = Number(oldRowValues[versionCol] || 0) + 1;
        if (updatedAtCol >= 0) oldRowValues[updatedAtCol] = nowIso;
        if (updatedByCol >= 0) oldRowValues[updatedByCol] = data.deviceId || '';
        writeSingleRow_(sheet, oldRowIdx + 1, headers, oldRowValues, TEXT_RUNNER_COLUMNS);
        oldCleared = true;
      }
    }

    let wasOfficial = false;
    let lapNumber = 0;
    const newExisting = cpCol >= 0 ? normalizeTimeValue_(values[newRowIdx][cpCol]) : '';
    const newExistingTs = cpTsCol >= 0 ? normalizeStr_(values[newRowIdx][cpTsCol]) : '';
    if (lapsMode && cpCol >= 0) {
      const newLaps = parseLapsCell_(cpLapsCol >= 0 ? values[newRowIdx][cpLapsCol] : '', newExisting, newExistingTs);
      newLaps.push({ time: targetTime, timestamp: recordedAt });
      newLaps.sort(function (a, b) { return (a.timestamp || a.time).localeCompare(b.timestamp || b.time); });
      const latest = newLaps[newLaps.length - 1];
      const newRowValues = sanitizeRowForWrite_(headers, values[newRowIdx]);
      newRowValues[cpCol] = latest.time;
      if (cpTsCol >= 0) newRowValues[cpTsCol] = latest.timestamp;
      if (cpLapsCol >= 0) newRowValues[cpLapsCol] = JSON.stringify(newLaps);
      if (versionCol >= 0) newRowValues[versionCol] = Number(newRowValues[versionCol] || 0) + 1;
      if (updatedAtCol >= 0) newRowValues[updatedAtCol] = nowIso;
      if (updatedByCol >= 0) newRowValues[updatedByCol] = data.deviceId || '';
      writeSingleRow_(sheet, newRowIdx + 1, headers, newRowValues, TEXT_RUNNER_COLUMNS);
      wasOfficial = true;
      lapNumber = newLaps.length;
    } else if (!newExisting && cpCol >= 0) {
      const newRowValues = sanitizeRowForWrite_(headers, values[newRowIdx]);
      newRowValues[cpCol] = targetTime;
      if (cpTsCol >= 0) newRowValues[cpTsCol] = recordedAt;
      if (cpLapsCol >= 0) newRowValues[cpLapsCol] = JSON.stringify([{ time: targetTime, timestamp: recordedAt }]);
      if (versionCol >= 0) newRowValues[versionCol] = Number(newRowValues[versionCol] || 0) + 1;
      if (updatedAtCol >= 0) newRowValues[updatedAtCol] = nowIso;
      if (updatedByCol >= 0) newRowValues[updatedByCol] = data.deviceId || '';
      writeSingleRow_(sheet, newRowIdx + 1, headers, newRowValues, TEXT_RUNNER_COLUMNS);
      wasOfficial = true;
      lapNumber = 1;
    }

    const canonicalNewBib = normalizeStr_(values[newRowIdx][bibCol]) || newBib;
    const runnerName = [
      nameCol >= 0 ? normalizeStr_(values[newRowIdx][nameCol]) : '',
      surnameCol >= 0 ? normalizeStr_(values[newRowIdx][surnameCol]) : ''
    ].filter(Boolean).join(' ');

    updateOrAppendLogEntry_(ss, ctx.logSheet, data.logId, {
      id: data.logId || Utilities.getUuid(),
      bib: canonicalNewBib,
      time: targetTime,
      recorded_at: recordedAt,
      matched: true,
      was_official: wasOfficial,
      device_id: data.deviceId || '',
      operation_id: data.operationId || '',
      point: 'checkpoint'
    });

    return {
      matched: true,
      wasOfficial: wasOfficial,
      lapNumber: lapNumber,
      oldCleared: oldCleared,
      runnerName: runnerName
    };
  }

  function deleteQuickCheckpoint_(ss, ctx, data) {
    const logId = String(data.logId || '').trim();
    const bib = String(data.bib || '').trim();
    const targetTime = normalizeTimeValue_(data.time);
    let deletedLog = false;
    let clearedRunner = false;

    const logSheet = ss.getSheetByName(ctx.logSheet);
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

    if (data.clearRunnerCheckpoint && bib && targetTime) {
      const sheet = ss.getSheetByName(ctx.runnersSheet);
      if (sheet && sheet.getLastRow() >= 2) {
        const values = sheet.getDataRange().getValues();
        const headers = values[0];
        const bibCol = headers.indexOf('bib');
        const cpCol = headers.indexOf('checkpoint_time');
        const cpTsCol = headers.indexOf('checkpoint_timestamp');
        const cpLapsCol = headers.indexOf('checkpoint_laps');
        const versionCol = headers.indexOf('version');
        const updatedAtCol = headers.indexOf('updated_at');
        const updatedByCol = headers.indexOf('updated_by');

        const row = findRowByBibGas_(values, bibCol, bib);
        if (row !== -1 && cpCol >= 0) {
          const currentCp = normalizeTimeValue_(values[row][cpCol]);
          const currentTs = cpTsCol >= 0 ? normalizeStr_(values[row][cpTsCol]) : '';
          const laps = parseLapsCell_(cpLapsCol >= 0 ? values[row][cpLapsCol] : '', currentCp, currentTs);
          const filtered = laps.filter(function (l) { return l.time !== targetTime; });
          if (filtered.length !== laps.length || currentCp === targetTime) {
            const rowValues = sanitizeRowForWrite_(headers, values[row]);
            const lastRem = filtered.length ? filtered[filtered.length - 1] : null;
            rowValues[cpCol] = lastRem ? lastRem.time : '';
            if (cpTsCol >= 0) rowValues[cpTsCol] = lastRem ? lastRem.timestamp : '';
            if (cpLapsCol >= 0) rowValues[cpLapsCol] = filtered.length ? JSON.stringify(filtered) : '';
            if (versionCol >= 0) rowValues[versionCol] = Number(rowValues[versionCol] || 0) + 1;
            if (updatedAtCol >= 0) rowValues[updatedAtCol] = panamaIso_(new Date());
            if (updatedByCol >= 0) rowValues[updatedByCol] = data.deviceId || '';
            writeSingleRow_(sheet, row + 1, headers, rowValues, TEXT_RUNNER_COLUMNS);
            clearedRunner = true;
          }
        }
      }
    }

    return { deletedLog: deletedLog, clearedRunner: clearedRunner };
  }

  function updateOrAppendLogEntry_(ss, logSheetName, logId, entry) {
    const sheet = ensureSheet_(ss, logSheetName, LOG_HEADERS, true);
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
    appendFormattedRow_(ss, logSheetName, LOG_HEADERS, [
      entry.id, entry.bib, entry.time, entry.recorded_at,
      entry.matched, entry.was_official, entry.device_id, entry.operation_id, entry.point || 'finish'
    ], ['id', 'bib', 'time', 'recorded_at', 'operation_id', 'point']);
  }

  function readConfigMapBySheet_(ss, configSheetName) {
    const rows = readObjects_(ss, configSheetName);
    const map = {};
    rows.forEach(function (r) {
      if (r.key) map[String(r.key)] = r.value;
    });
    return map;
  }

  function writeConfigMapBySheet_(ss, configSheetName, map) {
    const rows = Object.keys(map).map(function (k) {
      return { key: k, value: map[k] === undefined || map[k] === null ? '' : String(map[k]) };
    });
    writeObjects_(ss, configSheetName, ['key', 'value'], rows, ['key', 'value']);
  }

  function getConfig_(ss, ctx) {
    const map = readConfigMapBySheet_(ss, ctx.configSheet);
    const heats = parseJsonSafe_(map.heatStartTimes, {});
    const eventStats = parseJsonSafe_(map.eventStats, null);
    return {
      raceName: map.raceName ? String(map.raceName) : (ctx.name || ''),
      raceDate: normalizeDateValue_(map.raceDate || ctx.date),
      heatStartTimes: heats || {},
      lapsEnabled: map.lapsEnabled === 'true' || map.lapsEnabled === true,
      checkpointName: map.checkpointName ? String(map.checkpointName) : 'Punto de Control',
      eventStats: eventStats
    };
  }

  function setConfig_(ss, ctx, data) {
    const map = readConfigMapBySheet_(ss, ctx.configSheet);
    if (data.raceName !== undefined) map.raceName = String(data.raceName || '');
    if (data.raceDate !== undefined) map.raceDate = normalizeDateValue_(data.raceDate);
    if (data.heatStartTimes !== undefined) map.heatStartTimes = JSON.stringify(data.heatStartTimes || {});
    if (data.lapsEnabled !== undefined) map.lapsEnabled = String(!!data.lapsEnabled);
    if (data.checkpointName !== undefined) map.checkpointName = String(data.checkpointName || 'Punto de Control');
    writeConfigMapBySheet_(ss, ctx.configSheet, map);
    if (data.raceName !== undefined || data.raceDate !== undefined) {
      updateRaceIndexMeta_(ss, ctx.id, map.raceName, map.raceDate);
    }
    return { config: getConfig_(ss, ctx), races: listRaces_(ss).map(publicRace_) };
  }

  function resetEventStats_(ss, ctx) {
    const runners = readObjects_(ss, ctx.runnersSheet);
    const stats = {
      baselineTotal: runners.length,
      newRegistrations: 0,
      modifications: 0
    };
    const map = readConfigMapBySheet_(ss, ctx.configSheet);
    map.eventStats = JSON.stringify(stats);
    writeConfigMapBySheet_(ss, ctx.configSheet, map);
    return { eventStats: stats };
  }

  function reset_(ss, ctx) {
    writeObjects_(ss, ctx.runnersSheet, RUNNER_HEADERS, [], TEXT_RUNNER_COLUMNS);
    writeObjects_(ss, ctx.logSheet, LOG_HEADERS, [], ['id', 'bib', 'time', 'recorded_at', 'operation_id']);
    const map = readConfigMapBySheet_(ss, ctx.configSheet);
    delete map.eventStats;
    writeConfigMapBySheet_(ss, ctx.configSheet, map);
    return {};
  }

  /* ---------- Helpers de hojas y formatos ---------- */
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

  function readRecentLog_(ss, logSheetName, limit) {
    const sheet = ss.getSheetByName(logSheetName);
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
      if (header === 'arrival_time' || header === 'time' || header === 'net_time' || header === 'checkpoint_time') {
        const ms = val.getMilliseconds();
        const base = Utilities.formatDate(val, TZ, 'HH:mm:ss');
        if (ms > 0) return base + '.' + ('00' + ms).slice(-3);
        return base;
      }
      if (header === 'raceDate' || header === 'birthday' || header === 'date') {
        return Utilities.formatDate(val, TZ, 'yyyy-MM-dd');
      }
      return panamaIso_(val);
    }
    if (header === 'arrival_time' || header === 'time' || header === 'net_time' || header === 'checkpoint_time') {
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
          if (header === 'arrival_time' || header === 'time' || header === 'net_time' || header === 'checkpoint_time') return normalizeTimeValue_(val);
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

  function getIndexRev_() {
    return PropertiesService.getScriptProperties().getProperty(INDEX_REV_KEY) || '';
  }

  function bumpIndexRev_() {
    const next = String(Date.now()) + '-' + Math.floor(Math.random() * 10000);
    PropertiesService.getScriptProperties().setProperty(INDEX_REV_KEY, next);
    return next;
  }

  function getRev_(raceId) {
    const key = REV_PREFIX + (raceId || DEFAULT_RACE_ID);
    return PropertiesService.getScriptProperties().getProperty(key) || '';
  }

  function bumpRev_(raceId) {
    const key = REV_PREFIX + (raceId || DEFAULT_RACE_ID);
    const next = String(Date.now()) + '-' + Math.floor(Math.random() * 10000);
    PropertiesService.getScriptProperties().setProperty(key, next);
    return next;
  }

  function getCombinedRev_(raceId) {
    const idx = getIndexRev_() || bumpIndexRev_();
    const r = getRev_(raceId) || bumpRev_(raceId);
    return idx + ':' + r;
  }

  function normalizeStr_(v) {
    return (v === undefined || v === null) ? '' : String(v).trim();
  }

  function normalizeTimeValue_(val) {
    if (!val) return '';
    if (val instanceof Date) {
      const ms = val.getMilliseconds();
      const base = Utilities.formatDate(val, TZ, 'HH:mm:ss');
      if (ms > 0) return base + '.' + ('00' + ms).slice(-3);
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
